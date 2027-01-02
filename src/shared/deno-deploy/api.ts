/**
 * Deno Deploy API client — creates and deploys edge apps on Deno Deploy.
 * Used by the site builder as an alternative hosting provider to Bunny Edge Scripting.
 *
 * API base: https://api.deno.com/v2
 * Auth: Authorization: Bearer {DENO_DEPLOY_TOKEN}
 */

import { defineApiClient } from "#shared/api-client.ts";
import {
  denoDeployAppSlug,
  getDenoDeployOrgId,
  getDenoDeployOrgSlug,
  getDenoDeployToken,
} from "#shared/config.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import type {
  HostingProviderApi,
  PrepareSiteFn,
} from "#shared/provider-types.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { pollWithBackoff } from "#shared/retry.ts";
import { parseJson } from "#shared/validation/parse.ts";
import {
  DenoAppEnvVarsSchema,
  DenoAppIdentitySchema,
  type DenoEnvVar,
  type DenoRevision,
  DenoRevisionSchema,
} from "./schema.ts";

const DENO_API_BASE = "https://api.deno.com/v2";

/** Headers for all Deno Deploy API requests. */
const denoApiHeaders = (): Record<string, string> => ({
  Authorization: `Bearer ${getDenoDeployToken()}`,
  "Content-Type": "application/json",
});

/** The shared Deno Deploy client: base URL, Bearer auth, and the standard
 * status-and-message error parse. */
const denoClient = defineApiClient({
  baseUrl: DENO_API_BASE,
  headers: denoApiHeaders,
});

/** GET a Deno Deploy path and parse its body through `parse` (which throws
 * on an unreadable answer, the way `parseJson` does). */
const getDenoApi = async <T>(
  path: string,
  label: string,
  parse: (text: string) => T,
): Promise<Result<T>> => {
  const res = await denoClient.fetch(path, {}, label);
  return res.ok ? okResult(parse(res.value.text)) : res;
};

/**
 * Create a new Deno Deploy app with the given slug.
 * Returns the app ID and final slug.
 */
const createAppImpl = async (
  slug: string,
): Promise<Result<{ appId: string; slug: string }>> => {
  const orgId = getDenoDeployOrgId();
  const res = await denoClient.fetch(
    "/apps",
    {
      body: JSON.stringify({ orgId, slug }),
      method: "POST",
    },
    "Create app",
  );
  if (!res.ok) return res;

  const data = parseJson(DenoAppIdentitySchema, res.value.text);
  return okResult({ appId: data.id, slug: data.slug });
};

/** Fetch the current env vars for a Deno Deploy app, values included for
 * plain entries (secret entries mask their value). */
const getAppEnvVarsImpl = async (
  appId: string,
): Promise<Result<DenoEnvVar[]>> => {
  const result = await getDenoApi(
    `/apps/${encodeURIComponent(appId)}`,
    "Get app",
    (text) => parseJson(DenoAppEnvVarsSchema, text),
  );
  return result.ok ? okResult(result.value.env_vars) : result;
};

/** The app's secret var keys — the names-only view of
 * {@link getAppEnvVarsImpl}. Plain entries are readable variables (the
 * Support message tab edits one), not secrets, so they stay off this list. */
const getAppEnvVarNamesImpl = async (
  appId: string,
): Promise<Result<string[]>> => {
  const result = await getAppEnvVarsImpl(appId);
  return result.ok
    ? okResult(
        result.value.filter(({ secret }) => secret).map(({ key }) => key),
      )
    : result;
};

/** One env var entry as the PATCH body sends it. An existing record carries
 * its id and contexts. A new entry carries its key with the production
 * context, unless the caller narrows it. */
export interface DenoEnvVarUpdate {
  contexts?: "all" | string[];
  id?: string;
  key: string;
  secret?: boolean;
  value: string;
}

/** The default body for one env var entry. */
const denoEnvVarPatch = (entry: DenoEnvVarUpdate) => ({
  contexts: entry.contexts ?? ["production"],
  id: entry.id,
  key: entry.key,
  secret: entry.secret ?? true,
  value: entry.value,
});

/** PATCH env var entries onto a Deno Deploy app. The API deep-merges
 * env_vars by key, so every var the entries do not name stays untouched. */
const patchAppEnvVars = async (
  appId: string,
  entries: DenoEnvVarUpdate[],
  label: string,
) => {
  const patchRes = await denoClient.send(
    `/apps/${encodeURIComponent(appId)}`,
    {
      body: JSON.stringify({
        env_vars: entries.map(denoEnvVarPatch),
      }),
      method: "PATCH",
    },
    label,
  );
  return patchRes.ok ? okResult(undefined) : patchRes;
};

/**
 * Set ONE environment variable on a Deno Deploy app, plain or secret.
 */
const setEnvVarImpl = (appId: string, entry: DenoEnvVarUpdate) =>
  patchAppEnvVars(appId, [entry], "Set app env var");

/** Set secret environment variables on a Deno Deploy app, all in production.
 * (Re-sending existing secrets risks clearing them: the GET response masks
 * secret values, so a round-trip GET→merge→PATCH patches with empty
 * values. The supplied pairs always carry their full value.) */
const envVar = ([key, value]: [string, string]): DenoEnvVarUpdate => ({
  contexts: ["production"],
  key,
  secret: true,
  value,
});

const setEnvVarsImpl = (appId: string, secrets: [string, string][]) =>
  patchAppEnvVars(appId, secrets.map(envVar), "Set app env vars");

const REVISION_POLL_BACKOFF_MS = Array.from({ length: 20 }, () => 1_000);

type RevisionPoll =
  | { kind: "done"; result: Result<void> }
  | { kind: "pending" }
  | { kind: "unreadable"; error: string };

const revisionOutcome = (revision: DenoRevision): Result<void> | null => {
  if (revision.status === "succeeded") return okResult(undefined);
  if (revision.status === "queued" || revision.status === "building") {
    return null;
  }
  return errorResult(
    apiFaultText(
      paramFault(
        "revision_failed",
        `Deno revision ${revision.id}`,
        `${revision.status}: ${revision.failure_reason ?? revision.status}`,
      ),
    ),
  );
};

const fetchRevision = async (
  revisionId: string,
): Promise<Result<DenoRevision>> =>
  getDenoApi(
    `/revisions/${encodeURIComponent(revisionId)}`,
    "Get revision",
    (text) => parseJson(DenoRevisionSchema, text),
  );

const pollRevision = async (
  initial: DenoRevision,
  attempt: number,
): Promise<RevisionPoll> => {
  const current =
    attempt === 0 ? okResult(initial) : await fetchRevision(initial.id);
  if (!current.ok) return { error: current.error, kind: "unreadable" };
  const outcome = revisionOutcome(current.value);
  return outcome ? { kind: "done", result: outcome } : { kind: "pending" };
};

const waitForRevision = async (
  initial: DenoRevision,
): Promise<Result<void>> => {
  const final = await pollWithBackoff(
    (attempt) => pollRevision(initial, attempt),
    (poll) => poll.kind === "done",
    REVISION_POLL_BACKOFF_MS,
  );
  if (final.kind === "done") return final.result;
  if (final.kind === "unreadable") {
    return errorResult(
      apiFaultText(
        paramFault(
          "revision",
          "",
          `Deno revision ${initial.id} could not be read: ${final.error}`,
        ),
      ),
    );
  }
  return errorResult(
    apiFaultText(
      paramFault(
        "revision",
        "",
        `Deno revision ${initial.id} did not finish within ${REVISION_POLL_BACKOFF_MS.length} seconds`,
      ),
    ),
  );
};

/**
 * Deploy code to a Deno Deploy app (production deployment).
 * Returns the primary hostname for the deployment.
 */
const deployCodeImpl: HostingProviderApi["publishSite"] = async (
  appId,
  code,
) => {
  const res = await denoClient.fetch(
    `/apps/${encodeURIComponent(appId)}/deploy`,
    {
      body: JSON.stringify({
        assets: {
          "main.ts": { content: code, encoding: "utf-8", kind: "file" },
        },
        config: { runtime: { entrypoint: "main.ts", type: "dynamic" } },
        production: true,
      }),
      method: "POST",
    },
    "Deploy code",
  );
  if (!res.ok) return res;
  return waitForRevision(parseJson(DenoRevisionSchema, res.value.text));
};

/** Stubbable API for testing */
export const denoDeployApi = {
  createApp: createAppImpl,
  deployCode: deployCodeImpl,
  getAppEnvVars: getAppEnvVarsImpl,
  getEnvVarNames: getAppEnvVarNamesImpl,
  setEnvVar: setEnvVarImpl,
  setEnvVars: setEnvVarsImpl,
};

const prepareDenoSiteImpl: PrepareSiteFn = async (name, _code, secrets) => {
  const createResult = await denoDeployApi.createApp(denoDeployAppSlug(name));
  if (!createResult.ok) return createResult;
  const setResult = await denoDeployApi.setEnvVars(
    createResult.value.appId,
    secrets,
  );
  if (!setResult.ok) {
    return errorResult(
      apiFaultText(
        paramFault("secrets", "Failed to set secrets:", setResult.error),
      ),
    );
  }
  return okResult({
    defaultHostname: `https://${createResult.value.slug}.${getDenoDeployOrgSlug()}.deno.net`,
    hostingId: createResult.value.appId,
  });
};

export const denoHostingProvider: HostingProviderApi = {
  configEnvVar: "DENO_DEPLOY_TOKEN",
  getSecretNames: (hostingId) => denoDeployApi.getEnvVarNames(hostingId),
  prepareSite: prepareDenoSiteImpl,
  publishSite: (hostingId, code) => denoDeployApi.deployCode(hostingId, code),
  setSecrets: (hostingId, secrets) =>
    denoDeployApi.setEnvVars(hostingId, secrets),
};

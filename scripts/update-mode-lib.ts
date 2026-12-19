/**
 * The deploy workflows call the update-mode CLI twice per site:
 *
 *   begin <script-id> <site-url>
 *     Install the cache guards, set UPDATE_IN_PROGRESS and check the site
 *     at 10, 30 and 60 seconds until it serves its update page.
 *   end <script-id> <site-url> <build-tag>
 *     Wait for the new build, apply the cache policy and remove the flag.
 *
 * `begin` runs before the code upload, `end` after it. The checks are
 * single hits, and the gaps between them stay quiet: the gap lets the old
 * app stop serving and the flag set, where immediate repeated checking
 * kept the old app online and raced the propagation. A begin run-out
 * removes UPDATE_IN_PROGRESS again, so the site accepts writes, and the
 * error says to re-run the deploy. Any other failure after the flag is
 * set leaves it in place: a site stuck read-only is safer than a
 * half-migrated one, and a re-run of the same update lifts the flag on
 * success. The operator can also remove the variable by hand in the Bunny
 * dashboard (script -> Env Configuration -> Environment Secrets).
 *
 * `end` takes the release tag of the build the deploy just published and
 * waits until the served page names that build before it lifts the flag, so
 * an active page the old build still answers cannot lift it. A 503 answer
 * keeps the wait going: the new build serves the migration page until its
 * first migrations finish. The release tag matches the build tag
 * build-edge.ts bakes into the bundle.
 */

import { parsePositiveScriptId } from "#scripts/bunny-api.ts";
import {
  configureSiteCache,
  readCacheTarget,
} from "#scripts/bunny-site-cache.ts";
import { bunnyRequest, formatBunnyError } from "#scripts/deploy-edge-lib.ts";
import type { FetchText } from "#scripts/fetch-text.ts";
import type { CacheFailureStage } from "#shared/bunny-cache-policy.ts";
import { siteBaseUrl } from "#shared/site-address.ts";
import {
  fetchUpdatePageBody,
  UPDATE_FLAG_VALUE,
  UPDATE_IN_PROGRESS_VAR,
  type UpdateIoOptions,
  type UpdatePollIo,
  waitForBeginPropagation,
  waitForUpdatePage,
  waitOptionsFrom,
} from "#shared/update-guard.ts";

export const USAGE =
  "Usage: deno run scripts/update-mode.ts begin <script-id> <site-url>\n" +
  "       deno run scripts/update-mode.ts end <script-id> <site-url> <build-tag>";

export interface UpdateModeIo extends UpdateIoOptions {
  accessKey: string;
  fetchText: FetchText;
  log: (line: string) => void;
}

/** One resolved command: the base io plus the script and site it targets,
 * with the page fetch the wait polls. */
type ScopedIo = UpdateModeIo &
  UpdatePollIo & { scriptId: string; siteUrl: string };

/** The edge script's secrets endpoint, which every flag call shares. */
const secretsEndpoint = (io: ScopedIo): string =>
  `/compute/script/${encodeURIComponent(io.scriptId)}/secrets`;

/** Set the update flag. The end command deletes the secret. */
const upsertUpdateSecret = async (
  io: ScopedIo,
  value: string,
): Promise<void> => {
  const response = await bunnyRequest(
    io,
    secretsEndpoint(io),
    "PUT",
    JSON.stringify({ Name: UPDATE_IN_PROGRESS_VAR, Secret: value }),
  );
  if (!response.ok) {
    throw new Error(formatBunnyError("Set UPDATE_IN_PROGRESS", response));
  }
};

/** The secret's numeric id, or null while the script holds no update flag. */
const findUpdateSecretId = async (io: ScopedIo): Promise<number | null> => {
  const response = await bunnyRequest(io, secretsEndpoint(io), "GET");
  if (!response.ok) {
    throw new Error(formatBunnyError("List edge script secrets", response));
  }
  const secrets = JSON.parse(response.text) as {
    Secrets: { Id: number; Name: string }[] | null;
  };
  const match = (secrets.Secrets ?? []).find(
    (secret) => secret.Name === UPDATE_IN_PROGRESS_VAR,
  );
  return match?.Id ?? null;
};

const deleteUpdateSecret = async (
  io: ScopedIo,
  secretId: number,
): Promise<void> => {
  const response = await bunnyRequest(
    io,
    `${secretsEndpoint(io)}/${secretId}`,
    "DELETE",
  );
  if (!response.ok) {
    throw new Error(formatBunnyError("Delete UPDATE_IN_PROGRESS", response));
  }
};

/** Remove the update flag: find it by name, then delete it. A script that
 * holds no flag is already lifted (a re-run after a manual clear, for
 * example). */
const liftUpdateFlag = async (io: ScopedIo): Promise<void> => {
  const secretId = await findUpdateSecretId(io);
  if (secretId !== null) await deleteUpdateSecret(io, secretId);
};

/** Fetch the site's read-only page. A non-200 answer makes
 * `fetchUpdatePageBody` raise an `UpdatePageCheckError` that names the
 * status. The wait retries a 503 answer, the migration page, and ends on any
 * other status. */
const fetchReadOnlyPage = async (site: {
  fetchText: FetchText;
  siteUrl: string;
}): Promise<string> => {
  const url = `${siteBaseUrl(site.siteUrl)}/read-only`;
  return await fetchUpdatePageBody(site.fetchText, url);
};

/* jscpd:ignore-start -- static data, not code */
/** Keep site names, rule descriptions and provider errors out of public logs. */
const CACHE_FAILURES: Record<CacheFailureStage, string> = {
  activation: "Cannot activate the Bunny cache.",
  conflict: "A Bunny edge rule conflicts with the cache policy.",
  headers: "Bunny has an invalid cache key header.",
  lifetime: "Bunny forces an HTML cache lifetime.",
  read: "Cannot read the Bunny cache settings.",
  rule: "Cannot save a Bunny cache rule.",
  settings: "Cannot save the Bunny cache settings.",
};
/* jscpd:ignore-end */

const CACHE_REPAIR = "Run deno task cache:site with the script ID.";

const checkSiteCache = async (
  io: ScopedIo,
  mode: "guard" | "apply",
): Promise<void> => {
  const target = await readCacheTarget(io, Number(io.scriptId));
  if (!target.ok) {
    throw new Error(
      mode === "apply"
        ? "Cannot identify the linked Bunny pull zone. UPDATE_IN_PROGRESS remains set. Check the script in Bunny and repeat the deploy."
        : "Cannot identify the linked Bunny pull zone. Check the script in Bunny.",
    );
  }
  const result = await configureSiteCache(io, target.value.zoneId, mode);
  if (result.ok) return;
  const reason = CACHE_FAILURES[result.stage];
  if (result.canDeploy) {
    const safety =
      result.stage === "activation"
        ? "The privacy rules are in place."
        : "The Bunny cache is off.";
    io.log(`::warning::${reason} ${safety} ${CACHE_REPAIR}`);
    return;
  }
  const flag = mode === "apply" ? " UPDATE_IN_PROGRESS remains set." : "";
  throw new Error(
    `${reason}${flag} ${CACHE_REPAIR} Fix the cause and repeat the deploy.`,
  );
};

export const runUpdateMode = async (
  args: string[],
  io: UpdateModeIo,
): Promise<number> => {
  const [command, rawScriptId, siteUrl, buildTag] = args;
  const parsedScriptId = parsePositiveScriptId(rawScriptId);
  if (
    (command !== "begin" && command !== "end") ||
    parsedScriptId === null ||
    siteUrl === undefined ||
    (command === "end" && buildTag === undefined)
  ) {
    io.log(USAGE);
    return 1;
  }
  // The deploy workflows pass the site URL from a JSON payload. A site
  // whose URL is missing arrives as the string "null" (jq's rendering of a
  // JSON null) or an empty argument. Either must fail here, before the
  // flag write, not become a https://null page request.
  if (siteUrl.trim() === "" || siteUrl.trim() === "null") {
    io.log(
      "The deploy passed no site URL, so the update-mode wait has no page to check. Give the deploy the site's URL and re-run it.",
    );
    return 1;
  }
  const scopedIo: ScopedIo = {
    ...io,
    fetchPage: () => fetchReadOnlyPage({ fetchText: io.fetchText, siteUrl }),
    scriptId: String(parsedScriptId),
    siteUrl,
  };

  if (command === "begin") {
    await checkSiteCache(scopedIo, "guard");
    io.log(`Setting ${UPDATE_IN_PROGRESS_VAR}..`);
    await upsertUpdateSecret(scopedIo, UPDATE_FLAG_VALUE);
    // The schedule checks at 10, 30, and 60 seconds and stays quiet
    // between them. A run-out reverts the flag, so the site accepts
    // writes again.
    await waitForBeginPropagation(waitOptionsFrom(scopedIo, true), () =>
      liftUpdateFlag(scopedIo),
    );
    return 0;
  }

  // Only the build this deploy published may answer: an active page the old
  // build still serves must not lift the flag before the new build serves.
  await waitForUpdatePage(waitOptionsFrom(scopedIo, false, buildTag));
  await checkSiteCache(scopedIo, "apply");
  io.log(`Removing ${UPDATE_IN_PROGRESS_VAR}..`);
  await liftUpdateFlag(scopedIo);
  return 0;
};

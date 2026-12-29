/** Bunny pull-zone client: reads the edge script's linked pull zone, and adds
 *  or updates hostnames on the pull zone. */

import type * as v from "valibot";
import { edgeScriptSchema } from "#shared/bunny-answers.ts";
import {
  type BunnyApiError,
  type BunnyApiResult,
  type BunnyClient,
  bunnyClient,
  bunnyGetJson,
  bunnyInit,
  bunnySend,
  plainBunnyResult,
  reported,
} from "#shared/bunny-api.ts";
import {
  applyPullZoneCachePolicy,
  type CachePolicyMode,
  type CachePolicyResult,
  ZoneCacheSchema,
} from "#shared/bunny-cache-policy.ts";
import { getBunnyScriptId } from "#shared/config.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import { toStableHostname } from "#shared/site-address.ts";

const HOSTNAME_ALREADY_REGISTERED = "pullzone.hostname_already_registered";

type EdgeScriptResponse = v.InferOutput<typeof edgeScriptSchema>;

export type CdnHostnameResult = { ok: true; hostname: string } | BunnyApiError;

/** The edge script read result: the response data, or the API error. */
export type EdgeScriptResult =
  | { ok: true; data: EdgeScriptResponse }
  | BunnyApiError;

/** The edge-script read the derived lookups accept, so callers route it
 *  through the API seam: a replaced bunnyCdnApi.getEdgeScript is the one
 *  these lookups use. */
export type EdgeScriptLookup = {
  getEdgeScript: () => Promise<EdgeScriptResult>;
};

/**
 * Fetch the edge script details from the Bunny API using BUNNY_SCRIPT_ID.
 * Returns the DefaultHostname and LinkedPullZones.
 */
export const getEdgeScriptImpl = (): Promise<
  { ok: true; data: EdgeScriptResponse } | BunnyApiError
> =>
  bunnyGetJson(
    `/compute/script/${encodeURIComponent(getBunnyScriptId())}`,
    edgeScriptSchema,
    "Get edge script",
  );

/** Map the edge script's data, or pass the API error through. */
const withEdgeScript = async <T>(
  getEdgeScript: EdgeScriptLookup["getEdgeScript"],
  map: (data: EdgeScriptResponse) => T,
): Promise<T | BunnyApiError> => {
  const result = await getEdgeScript();
  if (!result.ok) return result;
  return map(result.data);
};

/**
 * Find the pull zone ID via the edge script's linked pull zones.
 */
export const findPullZoneIdImpl =
  ({ getEdgeScript }: EdgeScriptLookup) =>
  (): Promise<{ ok: true; id: number } | BunnyApiError> =>
    withEdgeScript(getEdgeScript, (data) => {
      const zone = data.LinkedPullZones[0];
      if (!zone) {
        return {
          error: apiFaultText(
            paramFault(
              "pull_zone",
              `Edge script ${getBunnyScriptId()}`,
              "has no linked pull zones",
            ),
          ),
          ok: false,
        };
      }
      return { id: zone.Id, ok: true };
    });

/**
 * Get the CDN hostname (DefaultHostname) from the edge script.
 * This is the stable hostname for CNAME targets, independent of request URL.
 */
const toCnameTarget = (hostname: string): string =>
  toStableHostname(hostname.replace(/^https?:\/\//, ""));

export const getCdnHostnameImpl =
  ({ getEdgeScript }: EdgeScriptLookup) =>
  (): Promise<CdnHostnameResult> =>
    withEdgeScript(getEdgeScript, (data) => ({
      hostname: toCnameTarget(data.DefaultHostname),
      ok: true,
    }));

/** POST to a Bunny CDN pull zone endpoint with JSON body. */
const pullZonePost = (
  pullZoneId: number,
  action: string | undefined,
  body: Record<string, unknown>,
  label: string,
  client: BunnyClient = bunnyClient,
): Promise<BunnyApiResult> => {
  const suffix = action ? `/${action}` : "";
  return bunnySend(
    `/pullzone/${pullZoneId}${suffix}`,
    "POST",
    label,
    JSON.stringify(body),
    client,
  );
};

/** Request a free ACME certificate for a hostname on a pull zone. */
const loadFreeCertificate = (hostname: string): Promise<BunnyApiResult> =>
  bunnySend(
    `/pullzone/loadFreeCertificate?hostname=${encodeURIComponent(hostname)}`,
    "GET",
    "Load free certificate",
  );

/** The reads validateCustomDomain needs from the API seam. */
export type PullZoneLookup = {
  findPullZoneId: () => Promise<{ ok: true; id: number } | BunnyApiError>;
};

/**
 * Validate a custom domain by adding it to the Bunny CDN pull zone
 * and enabling force SSL. Returns success or an error message.
 */
export const validateCustomDomainImpl =
  ({ findPullZoneId }: PullZoneLookup) =>
  async (hostname: string): Promise<BunnyApiResult> => {
    const zoneResult = await findPullZoneId();
    if (!zoneResult.ok) {
      return reported(zoneResult);
    }

    const pullZoneId = zoneResult.id;

    const hostnameResult = await pullZonePost(
      pullZoneId,
      "addHostname",
      { Hostname: hostname },
      "Add hostname",
    );
    if (
      !hostnameResult.ok &&
      hostnameResult.errorKey !== HOSTNAME_ALREADY_REGISTERED
    ) {
      return reported(hostnameResult);
    }

    const certResult = await loadFreeCertificate(hostname);
    if (!certResult.ok) {
      return reported(certResult);
    }

    const sslResult = await pullZonePost(
      pullZoneId,
      "setForceSSL",
      { ForceSSL: true, Hostname: hostname },
      "Set force SSL",
    );
    if (!sslResult.ok) {
      return reported(sslResult);
    }

    return { ok: true };
  };

/** Apply or verify the shared public-page cache policy on a pull zone. */
export const configurePullZoneCache = (
  pullZoneId: number,
  mode: CachePolicyMode = "apply",
  client: BunnyClient = bunnyClient,
): Promise<CachePolicyResult> =>
  applyPullZoneCachePolicy(
    {
      readZone: async () =>
        plainBunnyResult(
          await client.request(
            `/pullzone/${pullZoneId}`,
            bunnyInit("GET"),
            ZoneCacheSchema,
            "Read cache rules",
          ),
        ),
      saveRule: (rule) =>
        pullZonePost(
          pullZoneId,
          "edgerules/addOrUpdate",
          rule,
          "Save cache rule",
          client,
        ),
      updateZone: (settings) =>
        pullZonePost(
          pullZoneId,
          undefined,
          settings,
          "Configure pull zone",
          client,
        ),
      zoneId: pullZoneId,
    },
    mode,
  );

/** Configure a pull zone with the shared public-page cache policy. */
export const configurePullZoneCacheImpl = async (
  pullZoneId: number,
): Promise<BunnyApiResult> => {
  const result = await configurePullZoneCache(pullZoneId);
  return result.ok ? { ok: true } : { error: result.error, ok: false };
};

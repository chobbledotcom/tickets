import {
  act,
  type BunnyIo,
  getScript,
  type PullZoneId,
  read,
} from "#scripts/bunny-api.ts";
import {
  applyPullZoneCachePolicy,
  type CachePolicyMode,
  ZoneCacheSchema,
} from "#shared/bunny-cache-policy.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { siteBaseUrl } from "#shared/site-address.ts";

const BUNNY_HOST =
  /^(?:https?:\/\/)?[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.(?:bunny\.run|b-cdn\.net)\/?$/i;

export const readCacheTarget = async (
  io: BunnyIo,
  scriptId: number,
): Promise<Result<{ hostname: string; zoneId: PullZoneId }>> => {
  const script = await getScript(io, scriptId);
  if (!script.ok) return script;
  const { defaultHostname, pullZoneId } = script.value;
  if (!BUNNY_HOST.test(defaultHostname)) {
    return errorResult(
      `Script ${scriptId} did not return a Bunny default hostname.`,
    );
  }
  return okResult({
    hostname: new URL(siteBaseUrl(defaultHostname)).hostname,
    zoneId: pullZoneId,
  });
};

/** A dry run reads the same provider state and uses the same guards as apply. */
export const configureSiteCache = (
  io: BunnyIo,
  zoneId: number,
  mode: CachePolicyMode,
): Promise<Result<void>> => {
  const path = `/pullzone/${zoneId}`;
  return applyPullZoneCachePolicy(
    {
      readZone: () =>
        read(io, "Read cache rules", "GET", path, ZoneCacheSchema),
      saveRule: (body) =>
        act(io, "Save cache rule", "POST", `${path}/edgerules/addOrUpdate`, {
          body,
        }),
      updateZone: (body) =>
        act(io, "Configure pull zone", "POST", path, { body }),
      zoneId,
    },
    mode,
  );
};

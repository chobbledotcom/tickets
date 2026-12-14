import * as v from "valibot";
import { act, type BunnyIo, getScript, read } from "#scripts/bunny-api.ts";
import { siteCachePolicy } from "#scripts/bunny-cache-policy.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { siteBaseUrl } from "#shared/site-address.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

const BUNNY_HOST =
  /^(?:https?:\/\/)?[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.(?:bunny\.run|b-cdn\.net)\/?$/i;

export const readCacheTarget = async (
  io: BunnyIo,
  scriptId: number,
): Promise<Result<{ hostname: string; zoneId: number }>> => {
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

const ZoneRule = v.object({
  ActionType: v.number(),
  Description: v.nullable(v.string()),
  Enabled: v.boolean(),
  ExtraActions: v.nullable(v.array(v.unknown())),
  Guid: v.nullable(v.string()),
  OrderIndex: v.number(),
  ReadOnly: v.boolean(),
});

const ZoneCache = v.object({
  CacheControlMaxAgeOverride: integerAtLeast(-1),
  CacheKeyHeaders: v.nullable(v.string()),
  EdgeRules: v.array(ZoneRule),
  EnableSmartCache: v.boolean(),
});

type ExistingRule = v.InferOutput<typeof ZoneRule>;
type CacheRulePosition = { Description: string; OrderIndex: number };

/** A read-only Run Edge Script action selects the origin after a cache miss.
 * It cannot change cache policy unless the same rule has an extra action. */
const isScriptLink = (rule: ExistingRule): boolean =>
  rule.ReadOnly && rule.ActionType === 21 && !rule.ExtraActions?.length;

const ruleLabel = (rule: ExistingRule): string =>
  rule.Description || rule.Guid || "unnamed rule";

const preflight = (
  id: number,
  rules: ExistingRule[],
  wanted: CacheRulePosition[],
): Result<Map<string, string>> => {
  const managed = new Map<string, string>();
  for (const rule of rules) {
    const name = rule.Description;
    if (name !== null && wanted.some((entry) => entry.Description === name)) {
      if (rule.ReadOnly || !rule.Guid || managed.has(name)) {
        return errorResult(
          `Pull zone ${id}: expected one editable rule with an ID for "${name}". Review its Edge Rules in Bunny.`,
        );
      }
      // single-assignment-ignore: Index each managed rule once for the update.
      managed.set(name, rule.Guid);
      continue;
    }
    const label = ruleLabel(rule);
    if (rule.Enabled && !isScriptLink(rule)) {
      return errorResult(
        `Pull zone ${id}: cannot apply the cache policy with active rule "${label}". Review the rule in Bunny. Disable it only if this site no longer needs it.`,
      );
    }
    if (wanted.some((entry) => entry.OrderIndex === rule.OrderIndex)) {
      return errorResult(
        `Pull zone ${id}: rule "${label}" uses cache rule position ${rule.OrderIndex}. Choose a different position for it in Bunny.`,
      );
    }
  }
  return okResult(managed);
};

/** A dry run reads the same provider state and uses the same guards as apply. */
export const configureSiteCache = async (
  io: BunnyIo,
  zoneId: number,
  apply: boolean,
): Promise<Result<void>> => {
  const path = `/pullzone/${zoneId}`;
  const zone = await read(io, "Read cache rules", "GET", path, ZoneCache);
  if (!zone.ok) return zone;
  // Smart Cache excludes HTML. A zero lifetime disables the edge cache.
  const { CacheControlMaxAgeOverride, EnableSmartCache } = zone.value;
  if (!EnableSmartCache && CacheControlMaxAgeOverride > 0) {
    return errorResult(
      `Pull zone ${zoneId} forces an HTML cache lifetime of ${CacheControlMaxAgeOverride} seconds. Before you deploy, disable caching in Bunny. Set Cache expiration time to "Override: do not cache". Clear old cache entries. Then repeat the dry run.`,
    );
  }
  const headers = (zone.value.CacheKeyHeaders ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (headers.some((name) => !/^[!#$%&'*+.^_`|~a-z\d-]+$/i.test(name))) {
    return errorResult(
      `Pull zone ${zoneId} has an invalid cache key header. Review its Vary Cache settings in Bunny.`,
    );
  }
  const { rules, settings } = siteCachePolicy(headers);
  const existing = preflight(zoneId, zone.value.EdgeRules, rules);
  if (!existing.ok) return existing;
  if (!apply) return okResult(undefined);

  // Install the privacy rules before the zone can cache any HTML.
  for (const rule of rules) {
    const guid = existing.value.get(rule.Description);
    const body = guid === undefined ? rule : { ...rule, Guid: guid };
    const saved = await act(
      io,
      "Save cache rule",
      "POST",
      `${path}/edgerules/addOrUpdate`,
      { body },
    );
    if (!saved.ok) return saved;
  }
  return act(io, "Configure pull zone", "POST", path, { body: settings });
};

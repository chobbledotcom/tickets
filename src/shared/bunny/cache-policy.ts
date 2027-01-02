// effects: pure
/** Shared Bunny pull-zone cache policy, schema, and rollout planner. */

import { equal } from "@std/assert";
import { filterEntries } from "@std/collections";
import * as v from "valibot";
import { uniqueBy } from "#fp";
import {
  CREDENTIAL_HEADERS,
  ORIGIN_CACHE_HEADER,
  PRIVATE_IMMUTABLE,
  PRIVATE_NO_STORE,
  PUBLIC_PAGE_HEADERS,
} from "#shared/cache/headers.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import {
  errorResult,
  type Outcome,
  okResult,
  type Result,
} from "#shared/result.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

const BOOLEAN_ZONE_SETTINGS = {
  AddHostHeader: true,
  CacheErrorResponses: false,
  DisableCookies: false,
  EnableCacheSlice: false,
  EnableHostnameVary: true,
  EnableQueryStringOrdering: false,
  EnableRequestCoalescing: false,
  EnableSmartCache: false,
  IgnoreQueryStrings: false,
  UseBackgroundUpdate: false,
  UseStaleWhileOffline: false,
  UseStaleWhileUpdating: false,
} as const;

const BOOLEAN_SETTING_KEYS = Object.keys(
  BOOLEAN_ZONE_SETTINGS,
) as (keyof typeof BOOLEAN_ZONE_SETTINGS)[];

const SAFE_INT = v.pipe(v.number(), v.safeInteger());

const ActionSchema = v.object({
  ...v.entriesFromList(
    ["ActionParameter1", "ActionParameter2", "ActionParameter3"],
    v.nullish(v.string()),
  ),
  ActionType: integerAtLeast(0),
});

const TriggerSchema = v.object({
  Parameter1: v.nullish(v.string()),
  PatternMatches: v.nullable(v.array(v.string())),
  PatternMatchingType: integerAtLeast(0),
  Type: integerAtLeast(0),
});

const ZoneRuleSchema = v.object({
  ...ActionSchema.entries,
  Description: v.nullable(v.string()),
  Enabled: v.boolean(),
  ExtraActions: v.nullable(v.array(ActionSchema)),
  Guid: v.nullable(v.string()),
  OrderIndex: SAFE_INT,
  ReadOnly: v.boolean(),
  TriggerMatchingType: integerAtLeast(0),
  Triggers: v.nullable(v.array(TriggerSchema)),
});

export const ZoneCacheSchema = v.object({
  ...v.entriesFromList(BOOLEAN_SETTING_KEYS, v.boolean()),
  CacheControlMaxAgeOverride: integerAtLeast(-1),
  CacheControlPublicMaxAgeOverride: integerAtLeast(-1),
  CacheKeyHeaders: v.nullable(v.string()),
  EdgeRules: v.array(ZoneRuleSchema),
  EdgeScriptExecutionPhase: integerAtLeast(0),
  QueryStringVaryParameters: v.nullable(v.array(v.string()), []),
});

type ZoneCacheData = v.InferOutput<typeof ZoneCacheSchema>;
type ZoneSettings = Omit<ZoneCacheData, "EdgeRules">;
type ExistingRule = v.InferOutput<typeof ZoneRuleSchema>;
type CacheRulePosition = { Description: string; OrderIndex: number };
type ManagedRule = ExistingRule & { Guid: string };

// Bunny's -1 selects the origin policy rather than a fixed lifetime.
const ZONE_SETTINGS = {
  ...BOOLEAN_ZONE_SETTINGS,
  CacheControlMaxAgeOverride: -1,
  CacheControlPublicMaxAgeOverride: -1,
  EdgeScriptExecutionPhase: 0,
  QueryStringVaryParameters: [] as string[],
} satisfies Omit<ZoneSettings, "CacheKeyHeaders">;

/** Default dry-run pull zone that passes ZoneCacheSchema before policy install. */
export const DRY_RUN_PULL_ZONE: ZoneCacheData = {
  ...ZONE_SETTINGS,
  CacheControlMaxAgeOverride: 0,
  CacheKeyHeaders: null,
  DisableCookies: true,
  EdgeRules: [],
  EnableSmartCache: true,
};

const HEADER = { request: 1, response: 2 } as const;

const headerTrigger = (
  side: keyof typeof HEADER,
  name: string,
  pattern: string,
  exclude = false,
) => ({
  Parameter1: name,
  PatternMatches: [pattern],
  PatternMatchingType: exclude ? 2 : 0,
  Type: HEADER[side],
});

const privateResponse = {
  ActionParameter1: "0",
  ActionType: 3, // Override cache time before lookup, or reject storage after origin.
  Enabled: true,
  ExtraActions: [{ ActionParameter1: PRIVATE_NO_STORE, ActionType: 25 }],
  TriggerMatchingType: 0, // Match any trigger.
};

const guards = [
  {
    Description: "Tickets: bypass private requests",
    headerDescription: "Tickets: mark private requests private downstream",
    OrderIndex: -30,
    Triggers: [
      ...CREDENTIAL_HEADERS.map((name) => headerTrigger("request", name, "*")),
      { PatternMatches: ["GET"], PatternMatchingType: 2, Type: 9 },
    ],
  },
  {
    Description: "Tickets: store only explicit public responses",
    headerDescription: "Tickets: mark non-public responses private downstream",
    OrderIndex: -20,
    Triggers: [
      headerTrigger("response", ORIGIN_CACHE_HEADER, "*public*", true),
      headerTrigger("response", "Set-Cookie", "*"),
    ],
  },
];

const downstream = {
  ActionParameter1: "Cache-Control",
  ActionParameter2: PRIVATE_NO_STORE,
  ActionType: 5,
  Enabled: true,
  ExtraActions: [],
  TriggerMatchingType: 0,
};

const cacheRules = (vary: string) => [
  ...guards.flatMap(
    ({ headerDescription, Description, OrderIndex, Triggers }) => [
      { ...privateResponse, Description, OrderIndex, Triggers },
      {
        ...downstream,
        Description: headerDescription,
        OrderIndex: OrderIndex + 1,
        Triggers,
      },
    ],
  ),
  {
    ...downstream,
    ActionParameter1: "Vary",
    ActionParameter2: vary,
    Description: "Tickets: preserve public page variants downstream",
    OrderIndex: -10,
    Triggers: [headerTrigger("response", "ETag", '*"p1.*')],
  },
  {
    ...downstream,
    ActionParameter2: PRIVATE_IMMUTABLE,
    Description: "Tickets: keep immutable assets in the browser",
    OrderIndex: -9,
    Triggers: [
      headerTrigger("response", ORIGIN_CACHE_HEADER, PRIVATE_IMMUTABLE),
    ],
  },
];

const DOWNSTREAM_HEADERS = ["Accept-Encoding", ...PUBLIC_PAGE_HEADERS];

/** Header names are case-insensitive at both caches. */
const uniqueHeaders = uniqueBy((name: string) => name.toLowerCase());

const siteCachePolicy = (
  headers: string[],
): { rules: ReturnType<typeof cacheRules>; settings: ZoneSettings } => ({
  rules: cacheRules(
    uniqueHeaders([...DOWNSTREAM_HEADERS, ...headers]).join(", "),
  ),
  settings: {
    ...ZONE_SETTINGS,
    CacheKeyHeaders: uniqueHeaders([...headers, ...PUBLIC_PAGE_HEADERS]).join(
      ",",
    ),
  },
});

const headersOf = (value: string | null): string[] =>
  (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

const headerSet = (value: string | null): Set<string> =>
  new Set(headersOf(value).map((name) => name.toLowerCase()));

/** Rollout mode: check only, install guards without HTML caching, or apply all. */
export type CachePolicyMode = "check" | "guard" | "apply";

export type CacheFailureStage =
  | "read"
  | "lifetime"
  | "headers"
  | "conflict"
  | "rule"
  | "settings"
  | "activation";

export type CachePolicyResult =
  | { ok: true }
  | { ok: false; error: string; stage: CacheFailureStage; canDeploy: boolean };

const policyFailure = (
  stage: CacheFailureStage,
  error: string,
  canDeploy = false,
) => ({ canDeploy, error, ok: false as const, stage });

const HTML_CACHE_ACTIVATION_KEYS: readonly string[] = [
  "CacheControlMaxAgeOverride",
  "EnableSmartCache",
];

const changedSettings = (
  zone: ZoneCacheData,
  settings: ZoneSettings,
  mode: Exclude<CachePolicyMode, "check">,
): Partial<ZoneSettings> => {
  const current: Record<string, unknown> = zone;
  return filterEntries(settings, ([name, value]) => {
    if (mode === "guard" && HTML_CACHE_ACTIVATION_KEYS.includes(name)) {
      return false;
    }
    return name === "CacheKeyHeaders"
      ? !equal(
          headerSet(zone.CacheKeyHeaders),
          headerSet(settings.CacheKeyHeaders),
        )
      : !equal(current[name], value);
  });
};

const actionKey = (action: v.InferOutput<typeof ActionSchema>) => {
  const first = action.ActionParameter1;
  const name = action.ActionType === 5 ? first?.toLowerCase() : first;
  const second = action.ActionParameter2 ?? "";
  return [
    action.ActionType,
    name,
    name === "vary" ? headerSet(second) : second,
    action.ActionParameter3 ?? "",
  ];
};

const triggerKey = (trigger: v.InferOutput<typeof TriggerSchema>): string =>
  JSON.stringify([
    trigger.Type,
    trigger.Parameter1?.toLowerCase() ?? "",
    trigger.PatternMatchingType,
    trigger.PatternMatches,
  ]);

/** Match-any triggers have no order. Extra actions execute in order. */
const ruleKey = (rule: Omit<ExistingRule, "Guid" | "ReadOnly">) => [
  rule.Enabled,
  rule.OrderIndex,
  actionKey(rule),
  rule.ExtraActions?.map(actionKey) ?? [],
  rule.TriggerMatchingType,
  new Set(rule.Triggers?.map(triggerKey)),
];

/** A read-only Run Edge Script action selects the origin after a cache miss.
 * It cannot change cache policy unless the same rule has an extra action. */
const isScriptLink = (rule: ExistingRule): boolean =>
  rule.ReadOnly && rule.ActionType === 21 && !rule.ExtraActions?.length;

const ruleLabel = (rule: ExistingRule): string =>
  rule.Description || rule.Guid || "unnamed rule";

const checkUnmanagedRule = (
  id: number,
  rule: ExistingRule,
  wanted: CacheRulePosition[],
): Result<void> => {
  const label = ruleLabel(rule);
  if (rule.Enabled && !isScriptLink(rule)) {
    return errorResult(
      apiFaultText(
        paramFault(
          "cachePolicy",
          "",
          `Pull zone ${id}: cannot apply the cache policy with active rule "${label}". Review the rule in Bunny. Disable it only if this site no longer needs it.`,
        ),
      ),
    );
  }
  if (wanted.some((entry) => entry.OrderIndex === rule.OrderIndex)) {
    return errorResult(
      apiFaultText(
        paramFault(
          "cachePolicy",
          "",
          `Pull zone ${id}: rule "${label}" uses cache rule position ${rule.OrderIndex}. Choose a different position for it in Bunny.`,
        ),
      ),
    );
  }
  return okResult(undefined);
};

const preflight = (
  id: number,
  rules: ExistingRule[],
  wanted: CacheRulePosition[],
): Result<Map<string, ManagedRule>> => {
  const managed = new Map<string, ManagedRule>();
  for (const rule of rules) {
    const name = rule.Description;
    if (name !== null && wanted.some((entry) => entry.Description === name)) {
      if (rule.ReadOnly || !rule.Guid || managed.has(name)) {
        return errorResult(
          apiFaultText(
            paramFault(
              "cachePolicy",
              "",
              `Pull zone ${id}: expected one editable rule with an ID for "${name}". Review its Edge Rules in Bunny.`,
            ),
          ),
        );
      }
      // single-assignment-ignore: Index each managed rule once for the update.
      managed.set(name, { ...rule, Guid: rule.Guid });
      continue;
    }
    const unmanaged = checkUnmanagedRule(id, rule, wanted);
    if (!unmanaged.ok) return unmanaged;
  }
  return okResult(managed);
};

const checkedHeaders = (zoneId: number, zone: ZoneCacheData) => {
  // Smart Cache excludes HTML. A zero lifetime disables the edge cache.
  const { CacheControlMaxAgeOverride, EnableSmartCache } = zone;
  if (!EnableSmartCache && CacheControlMaxAgeOverride > 0) {
    return policyFailure(
      "lifetime",
      `Pull zone ${zoneId} forces an HTML cache lifetime of ${CacheControlMaxAgeOverride} seconds. Before you deploy, disable caching in Bunny. Set Cache expiration time to "Override: do not cache". Clear old cache entries. Then repeat the dry run.`,
    );
  }
  const headers = headersOf(zone.CacheKeyHeaders);
  if (
    headers.some(
      (name) => name === "*" || !/^[!#$%&'*+.^_`|~a-z\d-]+$/i.test(name),
    )
  ) {
    return policyFailure(
      "headers",
      `Pull zone ${zoneId} has an invalid cache key header. Review its Vary Cache settings in Bunny.`,
    );
  }
  return { ok: true as const, value: headers };
};

type EdgeRuleWrite = ReturnType<typeof cacheRules>[number] & {
  Guid?: string;
};

type PullZoneCacheTarget = {
  readZone: () => Promise<Result<ZoneCacheData>>;
  saveRule: (rule: EdgeRuleWrite) => Promise<Outcome>;
  updateZone: (settings: Partial<ZoneSettings>) => Promise<Outcome>;
  zoneId: number;
};

const policyReady = { ok: true } as const;

const saveDriftedRules = async (
  saveRule: PullZoneCacheTarget["saveRule"],
  rules: ReturnType<typeof cacheRules>,
  existing: Map<string, ManagedRule>,
  cacheOff: boolean,
): Promise<CachePolicyResult> => {
  for (const [index, rule] of rules.entries()) {
    const current = existing.get(rule.Description);
    if (current && equal(ruleKey(current), ruleKey(rule))) continue;
    const body = current ? { ...rule, Guid: current.Guid } : rule;
    const saved = await saveRule(body);
    if (!saved.ok) {
      // An active rule that still needs repair can override a zero lifetime.
      const safe =
        cacheOff &&
        rules.every((entry, i) => {
          if (i < index) return true;
          const active = existing.get(entry.Description);
          return !active?.Enabled || equal(ruleKey(active), ruleKey(entry));
        });
      return policyFailure("rule", saved.error, safe);
    }
  }
  return policyReady;
};

/** Apply or verify the shared cache policy against one pull zone. */
export const applyPullZoneCachePolicy = async (
  target: PullZoneCacheTarget,
  mode: CachePolicyMode,
): Promise<CachePolicyResult> => {
  const zone = await target.readZone();
  if (!zone.ok) return policyFailure("read", zone.error);
  const headers = checkedHeaders(target.zoneId, zone.value);
  if (!headers.ok) return headers;
  const { rules, settings } = siteCachePolicy(headers.value);
  const existing = preflight(target.zoneId, zone.value.EdgeRules, rules);
  if (!existing.ok) return policyFailure("conflict", existing.error);
  if (mode === "check") return policyReady;

  // Smart Cache alone still permits shared responses for some file types.
  const cacheOff =
    zone.value.CacheControlMaxAgeOverride === 0 &&
    zone.value.CacheControlPublicMaxAgeOverride <= 0;
  const saved = await saveDriftedRules(
    target.saveRule,
    rules,
    existing.value,
    cacheOff,
  );
  if (!saved.ok) return saved;
  const changes = changedSettings(zone.value, settings, mode);
  const keys = Object.keys(changes);
  if (keys.length === 0) return policyReady;
  const updated = await target.updateZone(changes);
  if (updated.ok) return policyReady;
  return keys.every((key) => HTML_CACHE_ACTIVATION_KEYS.includes(key))
    ? policyFailure("activation", updated.error, true)
    : policyFailure("settings", updated.error, cacheOff);
};

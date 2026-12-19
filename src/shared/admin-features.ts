// effects: pure
import * as v from "valibot";
import { type SqlStatement, sql, sqlJoin, sqlList, sqlName } from "#db/sql.ts";
import { LIVE_STATUSES } from "#payment/subscription-machine-spec.ts";
import { defineStoredJson } from "#shared/validation/stored-json.ts";

/** Which schema migration owns the database triggers for one usage source. */
export type FeatureTriggerMigration =
  | "first"
  | "savedRecords"
  | "subscriptions";

/** How a database trigger watches one usage source. Omit for a read-only usage
 *  fact that has no trigger of its own. */
export type FeatureTriggerSpec = {
  readonly migration: FeatureTriggerMigration;
  /** Override the default trigger base name (`table` for whole-table rules,
   *  `${feature}_${table}` for column rules). */
  readonly nameBase?: string;
  /** Fire only when the stored feature flag is currently off. */
  readonly onlyWhenOff?: true;
  /** Columns watched by an `AFTER UPDATE OF ...` trigger. */
  readonly updateColumns?: readonly string[];
};

type TableUsageSource = {
  readonly table: string;
  readonly trigger?: FeatureTriggerSpec;
};

type ColumnUsageSource = {
  readonly column: string;
  readonly match: SqlStatement;
  readonly table: string;
  readonly trigger?: FeatureTriggerSpec;
};

/** One structured usage source: either any row of `table`, or rows matching a
 *  column predicate. Both `inUseSql` and `ADMIN_FEATURE_TRIGGERS` derive from
 *  these declarations. */
export type FeatureUsageSource = ColumnUsageSource | TableUsageSource;

type TriggeredUsageSource = FeatureUsageSource & {
  readonly trigger: FeatureTriggerSpec;
};

type AdminFeatureSpec = {
  readonly key: string;
  readonly slug: string;
  /** Empty for freely toggleable features. Every locked feature names at least
   *  one trigger-backed source first, with any read-only usage facts after it. */
  readonly usage:
    | readonly []
    | readonly [TriggeredUsageSource, ...FeatureUsageSource[]];
};

type SnakeCase<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Head}_${SnakeCase<Tail>}`
  : S;

/**
 * The admin features operators can choose to show. This one registry drives the
 * stored JSON shape, settings table, detail routes, copy keys, usage SQL,
 * database triggers, cache invalidation columns, and nav visibility.
 */
/* jscpd:ignore-start -- declarative feature usage registry */
const ADMIN_FEATURE_SPECS = [
  { key: "site", slug: "site", usage: [] },
  {
    key: "attributes",
    slug: "attributes",
    usage: [
      {
        table: "attributes",
        trigger: { migration: "first", updateColumns: ["name", "sort_order"] },
      },
    ],
  },
  {
    key: "questions",
    slug: "questions",
    usage: [
      {
        table: "questions",
        trigger: {
          migration: "first",
          updateColumns: ["text", "sort_order", "display_type", "assign_all"],
        },
      },
      {
        column: "trigger",
        match: sql`= 'answer'`,
        table: "modifiers",
        trigger: {
          migration: "savedRecords",
          onlyWhenOff: true,
          updateColumns: ["trigger"],
        },
      },
    ],
  },
  {
    key: "modifiers",
    slug: "modifiers",
    usage: [
      {
        table: "modifiers",
        trigger: {
          migration: "first",
          updateColumns: [
            "name",
            "calc_kind",
            "calc_value",
            "direction",
            "active",
            "trigger",
            "code",
            "code_index",
            "scope",
            "stock",
            "max_per_order",
            "min_subtotal",
            "min_visits",
          ],
        },
      },
    ],
  },
  {
    key: "logistics",
    slug: "logistics",
    usage: [
      {
        table: "logistics_agents",
        trigger: { migration: "first", updateColumns: ["name"] },
      },
      {
        column: "uses_logistics",
        match: sql`= 1`,
        table: "listings",
        trigger: { migration: "first", updateColumns: ["uses_logistics"] },
      },
    ],
  },
  {
    key: "apiKeys",
    slug: "api-keys",
    usage: [{ table: "api_keys", trigger: { migration: "first" } }],
  },
  {
    key: "servicing",
    slug: "servicing",
    usage: [
      {
        column: "kind",
        match: sql`= 'servicing'`,
        table: "attendees",
        trigger: {
          migration: "first",
          nameBase: "servicing",
          updateColumns: ["kind", "pii_blob"],
        },
      },
    ],
  },
  { key: "money", slug: "money", usage: [] },
  { key: "externalSources", slug: "external-sources", usage: [] },
  {
    key: "invoices",
    slug: "invoices",
    usage: [
      {
        table: "invoices",
        trigger: { migration: "savedRecords", onlyWhenOff: true },
      },
    ],
  },
  {
    key: "subscriptions",
    slug: "subscriptions",
    usage: [
      {
        column: "recurring_price",
        match: sql`> 0`,
        table: "listings",
        trigger: {
          migration: "subscriptions",
          updateColumns: ["recurring_price"],
        },
      },
      // A live subscription on a booking line keeps Subscriptions in use even
      // after a listing stops offering new recurring bookings.
      {
        column: "subscription_status",
        match: sql`IN (${sqlList(LIVE_STATUSES)})`,
        table: "listing_attendees",
      },
    ],
  },
  {
    key: "categories",
    slug: "categories",
    usage: [
      {
        table: "categories",
        trigger: { migration: "savedRecords", onlyWhenOff: true },
      },
    ],
  },
  {
    key: "warehouse",
    slug: "warehouse",
    usage: [
      {
        table: "stock_locations",
        trigger: { migration: "savedRecords", onlyWhenOff: true },
      },
      {
        table: "stock_items",
        trigger: { migration: "savedRecords", onlyWhenOff: true },
      },
    ],
  },
] as const satisfies readonly AdminFeatureSpec[];
/* jscpd:ignore-end */

const usageExistsSql = (source: FeatureUsageSource): SqlStatement =>
  "column" in source
    ? sql`EXISTS (SELECT 1 FROM ${sqlName(source.table)} WHERE ${sqlName(source.column)} ${source.match})`
    : sql`EXISTS (SELECT 1 FROM ${sqlName(source.table)})`;

const inUseSqlFor = (
  usage: readonly FeatureUsageSource[],
): SqlStatement | null =>
  usage.length === 0 ? null : sqlJoin(usage.map(usageExistsSql), sql` OR `);

type AdminFeatureDefinitionFor<
  Spec extends (typeof ADMIN_FEATURE_SPECS)[number],
> = Spec extends unknown
  ? {
      readonly descriptionKey: `features.${SnakeCase<Spec["slug"]>}.description`;
      readonly inUseSql: Spec["usage"] extends readonly []
        ? null
        : SqlStatement;
      readonly key: Spec["key"];
      readonly labelKey: `features.${SnakeCase<Spec["slug"]>}.name`;
      readonly slug: Spec["slug"];
      readonly usage: Spec["usage"];
    }
  : never;

export type AdminFeatureDefinition = AdminFeatureDefinitionFor<
  (typeof ADMIN_FEATURE_SPECS)[number]
>;

export const ADMIN_FEATURES: readonly AdminFeatureDefinition[] =
  ADMIN_FEATURE_SPECS.map((spec) => {
    const section = spec.slug.replaceAll("-", "_");
    return {
      descriptionKey: `features.${section}.description`,
      inUseSql: inUseSqlFor(spec.usage),
      key: spec.key,
      labelKey: `features.${section}.name`,
      slug: spec.slug,
      usage: spec.usage,
    };
  }) as AdminFeatureDefinition[];

export type AdminFeatureKey = AdminFeatureDefinition["key"];
export type EnabledFeatures = { [Key in AdminFeatureKey]: boolean };

/** Host-level capabilities enabled by deployment config, kept separate from
 *  stored operator feature choices. */
export const HOST_CAPABILITY_KEYS = [
  "builder",
  "domains",
  "storage",
  "support",
] as const;

export type HostCapability = (typeof HOST_CAPABILITY_KEYS)[number];

/** Every switch a route, nav entry, tab, or field can require. */
export type SiteFeature = AdminFeatureKey | HostCapability;

/** Live on/off state of every admin feature and host capability. */
export type SiteFeatures = Readonly<Record<SiteFeature, boolean>>;

export const hasRequiredFeatures = (
  required: readonly SiteFeature[] | undefined,
  active: SiteFeatures,
): boolean =>
  required === undefined || required.every((feature) => active[feature]);

/** The first required feature that is off, or null when every one is on. */
export const firstDisabledFeature = (
  required: readonly SiteFeature[] | undefined,
  active: SiteFeatures,
): SiteFeature | null => required?.find((feature) => !active[feature]) ?? null;

type AdminFeaturesByKey = {
  [Feature in AdminFeatureDefinition as Feature["key"]]: Feature;
};

/** Each feature, by its key. */
export const ADMIN_FEATURES_BY_KEY = Object.fromEntries(
  ADMIN_FEATURES.map((feature) => [feature.key, feature]),
) as AdminFeaturesByKey;

const FEATURE_KEYS = ADMIN_FEATURES.map(
  (feature) => feature.key,
) as AdminFeatureKey[];

const EnabledFeaturesSchema = v.record(v.picklist(FEATURE_KEYS), v.boolean());
const enabledFeaturesJson = defineStoredJson(EnabledFeaturesSchema);

const DEFAULT_ENABLED_FEATURES = Object.freeze(
  Object.fromEntries(FEATURE_KEYS.map((key) => [key, false])),
) as EnabledFeatures;

/** Parse the plain JSON setting. An absent row is the expected all-hidden
 * default. A key the stored JSON lacks reads as off, so a new feature needs no
 * migration. An unknown or non-boolean key is malformed and throws. */
export const parseEnabledFeatures = (value: string): EnabledFeatures => {
  if (value === "") return DEFAULT_ENABLED_FEATURES;
  const stored = enabledFeaturesJson.read(
    value,
    "settings.enabled_features",
  ) as Partial<EnabledFeatures>;
  return { ...DEFAULT_ENABLED_FEATURES, ...stored };
};

/* jscpd:ignore-start -- one-line codec write delegation coincidence */
export const serializeEnabledFeatures = (features: EnabledFeatures): string =>
  enabledFeaturesJson.write(features, "settings.enabled_features");
/* jscpd:ignore-end */

export const setFeatureEnabled = (
  features: EnabledFeatures,
  key: AdminFeatureKey,
  enabled: boolean,
): EnabledFeatures => ({ ...features, [key]: enabled });

/** Features with saved records remain shown even if their stored preference is
 * false. Money's usage value is always false, so it remains freely toggleable. */
export const enabledFeaturesWithUsage = (
  configured: EnabledFeatures,
  usage: EnabledFeatures,
): EnabledFeatures =>
  Object.fromEntries(
    ADMIN_FEATURES.map(({ key }) => [key, configured[key] || usage[key]]),
  ) as EnabledFeatures;

export const featureBySlug = (slug: string): AdminFeatureDefinition | null =>
  ADMIN_FEATURES.find((feature) => feature.slug === slug) ?? null;

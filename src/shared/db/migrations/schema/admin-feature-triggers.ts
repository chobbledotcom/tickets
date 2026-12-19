// effects: pure
import {
  enabledFeaturesAreValidSql,
  storedFeatureEnabledSql,
} from "#db/admin-feature-sql.ts";
import {
  type SqlStatement,
  sql,
  sqlLiteral,
  sqlName,
  sqlNames,
} from "#db/sql.ts";
import {
  type AdminFeatureDefinition,
  parseEnabledFeatures,
  serializeEnabledFeatures,
  setFeatureEnabled,
} from "#shared/admin-features.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import type { Trigger } from "./types.ts";

type LockedFeature = Extract<
  AdminFeatureDefinition,
  { inUseSql: SqlStatement }
>["key"];

type FeatureWriteSource<Key extends LockedFeature = LockedFeature> = {
  columns?: readonly string[];
  feature: Key;
  name: string;
  table: string;
  when?: SqlStatement;
} & ({ event: "INSERT" } | { columns: readonly string[]; event: "UPDATE" });

const recordInsert = <Key extends LockedFeature>(
  feature: Key,
  table: string,
): FeatureWriteSource<Key> => ({
  event: "INSERT",
  feature,
  name: `trg_admin_feature_${table}_insert`,
  table,
});

/** Any saved row of `table` puts `feature` in use: a new row, or an edit of
 * one of `columns`. */
const recordSources = <Key extends LockedFeature>(
  feature: Key,
  table: string,
  columns: readonly string[],
): FeatureWriteSource<Key>[] => [
  recordInsert(feature, table),
  {
    columns,
    event: "UPDATE",
    feature,
    name: `trg_admin_feature_${table}_update`,
    table,
  },
];

/** A row saved with `column` matching `inUse` puts `feature` in use, on create
 * and on edit. */
const tableColumnSources = <Key extends LockedFeature>(
  feature: Key,
  table: string,
  column: string,
  inUse: SqlStatement,
  onlyWhenOff = false,
): FeatureWriteSource<Key>[] =>
  (["INSERT", "UPDATE"] as const).map((event) => ({
    columns: [column],
    event,
    feature,
    name: `trg_admin_feature_${feature}_${table}_${event.toLowerCase()}`,
    table,
    when: onlyWhenOff
      ? sql`NEW.${sqlName(column)} ${inUse} AND NOT ${storedFeatureEnabledSql(feature)}`
      : sql`NEW.${sqlName(column)} ${inUse}`,
  }));

/** The sources that the 2026-07-15 migration made triggers for. */
const FIRST_SOURCES = [
  ...recordSources("attributes", "attributes", ["name", "sort_order"]),
  ...recordSources("questions", "questions", [
    "text",
    "sort_order",
    "display_type",
    "assign_all",
  ]),
  ...recordSources("modifiers", "modifiers", [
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
  ]),
  ...recordSources("logistics", "logistics_agents", ["name"]),
  ...tableColumnSources("logistics", "listings", "uses_logistics", sql`= 1`),
  recordInsert("apiKeys", "api_keys"),
  {
    columns: ["kind"],
    event: "INSERT",
    feature: "servicing",
    name: "trg_admin_feature_servicing_insert",
    table: "attendees",
    when: sql`NEW.kind = 'servicing'`,
  },
  {
    columns: ["kind", "pii_blob"],
    event: "UPDATE",
    feature: "servicing",
    name: "trg_admin_feature_servicing_update",
    table: "attendees",
    when: sql`NEW.kind = 'servicing'`,
  },
] satisfies FeatureWriteSource[];

/** These read listing columns that the 2026-11-10 migration adds, so that
 * migration owns their triggers. */
const SUBSCRIPTION_SOURCES = tableColumnSources(
  "subscriptions",
  "listings",
  "recurring_price",
  sql`> 0`,
);

type EarlierFeature = (
  | typeof FIRST_SOURCES
  | typeof SUBSCRIPTION_SOURCES
)[number]["feature"];

/** Every feature with a usage rule must have at least one write source. */
const SAVED_RECORD_TABLES = {
  categories: ["categories"],
  invoices: ["invoices"],
  warehouse: ["stock_locations", "stock_items"],
} satisfies Record<
  Exclude<LockedFeature, EarlierFeature>,
  [string, ...string[]]
>;

const SAVED_RECORD_COLUMN_SOURCES = [
  ...tableColumnSources(
    "questions",
    "modifiers",
    "trigger",
    sql`= 'answer'`,
    true,
  ),
] satisfies FeatureWriteSource[];

export const SAVED_RECORD_FEATURES = [
  ...(Object.keys(SAVED_RECORD_TABLES) as (keyof typeof SAVED_RECORD_TABLES)[]),
  "questions",
] as const;

const SAVED_RECORD_SOURCES: FeatureWriteSource[] = [
  ...(
    Object.keys(SAVED_RECORD_TABLES) as (keyof typeof SAVED_RECORD_TABLES)[]
  ).flatMap((feature) => {
    const when = sql`NOT ${storedFeatureEnabledSql(feature)}`;
    return SAVED_RECORD_TABLES[feature].map((table) => ({
      ...recordInsert(feature, table),
      when,
    }));
  }),
  ...SAVED_RECORD_COLUMN_SOURCES,
];

const FEATURE_WRITE_SOURCES = [
  ...FIRST_SOURCES,
  ...SUBSCRIPTION_SOURCES,
  ...SAVED_RECORD_SOURCES,
];

const initialFeaturesFor = (feature: LockedFeature): string =>
  serializeEnabledFeatures(
    setFeatureEnabled(parseEnabledFeatures(""), feature, true),
  );

const triggerEvent = (source: FeatureWriteSource): SqlStatement =>
  source.event === "UPDATE"
    ? sql`AFTER UPDATE OF ${sqlNames(source.columns)}`
    : sql`AFTER INSERT`;

const featureWriteTrigger = (source: FeatureWriteSource): Trigger => ({
  name: source.name,
  sql: sql`CREATE TRIGGER IF NOT EXISTS ${sqlName(source.name)}
${triggerEvent(source)} ON ${sqlName(source.table)}
FOR EACH ROW${source.when ? sql`\nWHEN ${source.when}` : sql``}
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM settings
    WHERE key = ${sqlLiteral(CONFIG_KEYS.ENABLED_FEATURES)}
      AND NOT (${enabledFeaturesAreValidSql(sql`value`)})
  ) THEN RAISE(ABORT, 'enabled feature setting is invalid') END;
  INSERT INTO settings (key, value)
  VALUES (${sqlLiteral(CONFIG_KEYS.ENABLED_FEATURES)}, ${sqlLiteral(initialFeaturesFor(source.feature))})
  ON CONFLICT(key) DO UPDATE SET
    value = json_set(value, ${sqlLiteral(`$.${source.feature}`)}, json('true'));
  INSERT INTO settings (key, value)
  VALUES (${sqlLiteral(CONFIG_KEYS.SETTINGS_VERSION)}, '1')
  ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1;
END`,
  table: source.table,
  uses: {
    [source.table]: source.columns ?? [],
    settings: ["key", "value"],
  },
});

export const ADMIN_FEATURE_TRIGGERS =
  FEATURE_WRITE_SOURCES.map(featureWriteTrigger);

const namesOf = (sources: FeatureWriteSource[]): string[] =>
  sources.map(({ name }) => name);

export const FIRST_FEATURE_TRIGGER_NAMES = namesOf(FIRST_SOURCES);

export const SUBSCRIPTION_TRIGGER_NAMES = namesOf(SUBSCRIPTION_SOURCES);

export const SAVED_RECORD_TRIGGER_NAMES = namesOf(SAVED_RECORD_SOURCES);

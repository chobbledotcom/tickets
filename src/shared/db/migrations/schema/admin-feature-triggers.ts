// effects: pure
import { enabledFeaturesAreValidSql } from "#db/admin-feature-sql.ts";
import {
  type SqlStatement,
  sql,
  sqlLiteral,
  sqlName,
  sqlNames,
} from "#db/sql.ts";
import {
  type AdminFeatureKey,
  LIVE_SUBSCRIPTION_STATUS_SQL,
  parseEnabledFeatures,
  serializeEnabledFeatures,
  setFeatureEnabled,
} from "#shared/admin-features.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import type { Trigger } from "./types.ts";

type FeatureWriteSourceBase = {
  columns?: readonly string[];
  feature: AdminFeatureKey;
  name: string;
  table: string;
  when?: SqlStatement;
};

type FeatureWriteSource = FeatureWriteSourceBase &
  ({ event: "INSERT" } | { columns: readonly string[]; event: "UPDATE" });

/** Any saved row of `table` puts `feature` in use: a new row, or an edit of
 * one of `columns`. */
const recordSources = (
  feature: AdminFeatureKey,
  table: string,
  columns: readonly string[],
): FeatureWriteSource[] => [
  {
    event: "INSERT",
    feature,
    name: `trg_admin_feature_${table}_insert`,
    table,
  },
  {
    columns,
    event: "UPDATE",
    feature,
    name: `trg_admin_feature_${table}_update`,
    table,
  },
];

/** One column puts a feature in use on insert and on update. */
const columnSources = (
  feature: AdminFeatureKey,
  table: string,
  column: string,
  inUse: SqlStatement,
): FeatureWriteSource[] =>
  (["INSERT", "UPDATE"] as const).map((event) => ({
    columns: [column],
    event,
    feature,
    name: `trg_admin_feature_${feature}_${table}_${event.toLowerCase()}`,
    table,
    when: sql`NEW.${sqlName(column)} ${inUse}`,
  }));

/** The sources that the 2026-07-15 migration made triggers for. */
const FIRST_SOURCES: FeatureWriteSource[] = [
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
  ...columnSources("logistics", "listings", "uses_logistics", sql`= 1`),
  {
    event: "INSERT",
    feature: "apiKeys",
    name: "trg_admin_feature_api_keys_insert",
    table: "api_keys",
  },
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
];

/** These read listing columns that the 2026-11-10 migration adds, so that
 * migration owns their triggers. */
const SUBSCRIPTION_SOURCES = columnSources(
  "subscriptions",
  "listings",
  "recurring_price",
  sql`> 0`,
);

export const SUBSCRIPTION_FEATURE_IS_OFF = sql`NOT EXISTS (
  SELECT 1 FROM settings AS setting
  WHERE setting.key = ${sqlLiteral(CONFIG_KEYS.ENABLED_FEATURES)}
    AND json_type(setting.value, '$.subscriptions') = 'true'
)`;

const LIVE_BOOKING_SOURCES = columnSources(
  "subscriptions",
  "listing_attendees",
  "subscription_status",
  sql`${LIVE_SUBSCRIPTION_STATUS_SQL} AND ${SUBSCRIPTION_FEATURE_IS_OFF}`,
);

const FEATURE_WRITE_SOURCES = [
  ...FIRST_SOURCES,
  ...SUBSCRIPTION_SOURCES,
  ...LIVE_BOOKING_SOURCES,
];

const initialFeaturesFor = (feature: AdminFeatureKey): string =>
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

export const LIVE_BOOKING_TRIGGER_NAMES = namesOf(LIVE_BOOKING_SOURCES);

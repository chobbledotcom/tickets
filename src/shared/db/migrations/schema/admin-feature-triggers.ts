// effects: pure
import {
  enabledFeaturesAreValidSql,
  storedFeatureEnabledSql,
} from "#db/admin-feature-sql.ts";
import {
  type SqlStatement,
  sql,
  sqlJoin,
  sqlLiteral,
  sqlName,
  sqlNames,
} from "#db/sql.ts";
import { compact, unique } from "#fp";
import {
  ADMIN_FEATURES,
  type AdminFeatureDefinition,
  type FeatureTriggerMigration,
  type FeatureUsageSource,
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

type SavedRecordFeatureMap = {
  [Def in AdminFeatureDefinition as Extract<
    Def["usage"][number],
    { readonly trigger: { readonly migration: "savedRecords" } }
  > extends never
    ? never
    : Def["key"]]: Def["key"];
};

type SavedRecordFeature = SavedRecordFeatureMap[keyof SavedRecordFeatureMap];

type FeatureWriteSource = {
  readonly columns: readonly string[];
  readonly event: "INSERT" | "UPDATE";
  readonly feature: LockedFeature;
  readonly migration: FeatureTriggerMigration;
  readonly name: string;
  readonly table: string;
  readonly when: SqlStatement | null;
};

const whenClauseFor = (
  feature: LockedFeature,
  source: FeatureUsageSource,
  onlyWhenOff: boolean,
): SqlStatement | null => {
  const parts = compact([
    "column" in source
      ? sql`NEW.${sqlName(source.column)} ${source.match}`
      : null,
    onlyWhenOff ? sql`NOT ${storedFeatureEnabledSql(feature)}` : null,
  ]);
  return parts.length === 0 ? null : sqlJoin(parts, sql` AND `);
};

const triggerBaseName = (
  feature: LockedFeature,
  source: FeatureUsageSource,
  nameBase: string | undefined,
): string =>
  nameBase ??
  ("column" in source ? `${feature}_${source.table}` : source.table);

const sourcesForUsage = (
  feature: LockedFeature,
  source: FeatureUsageSource,
): FeatureWriteSource[] => {
  const { trigger } = source;
  if (trigger === undefined) return [];
  const base = triggerBaseName(feature, source, trigger.nameBase);
  const when = whenClauseFor(feature, source, trigger.onlyWhenOff === true);
  const insert: FeatureWriteSource = {
    columns: "column" in source ? [source.column] : [],
    event: "INSERT",
    feature,
    migration: trigger.migration,
    name: `trg_admin_feature_${base}_insert`,
    table: source.table,
    when,
  };
  if (trigger.updateColumns === undefined) return [insert];
  return [
    insert,
    {
      columns: trigger.updateColumns,
      event: "UPDATE",
      feature,
      migration: trigger.migration,
      name: `trg_admin_feature_${base}_update`,
      table: source.table,
      when,
    },
  ];
};

const ALL_WRITE_SOURCES: readonly FeatureWriteSource[] = ADMIN_FEATURES.flatMap(
  (feature) =>
    feature.usage.flatMap((source) =>
      sourcesForUsage(feature.key as LockedFeature, source),
    ),
);

const sourcesForMigration = (
  migration: FeatureTriggerMigration,
): FeatureWriteSource[] =>
  ALL_WRITE_SOURCES.filter((source) => source.migration === migration);

const FIRST_SOURCES = sourcesForMigration("first");
const SUBSCRIPTION_SOURCES = sourcesForMigration("subscriptions");
const SAVED_RECORD_SOURCES = sourcesForMigration("savedRecords");

export const SAVED_RECORD_FEATURES = unique(
  SAVED_RECORD_SOURCES.map(({ feature }) => feature),
) as readonly SavedRecordFeature[];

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
    [source.table]: source.columns,
    settings: ["key", "value"],
  },
});

export const ADMIN_FEATURE_TRIGGERS =
  FEATURE_WRITE_SOURCES.map(featureWriteTrigger);

const namesOf = (sources: readonly FeatureWriteSource[]): string[] =>
  sources.map(({ name }) => name);

export const FIRST_FEATURE_TRIGGER_NAMES = namesOf(FIRST_SOURCES);

export const SUBSCRIPTION_TRIGGER_NAMES = namesOf(SUBSCRIPTION_SOURCES);

export const SAVED_RECORD_TRIGGER_NAMES = namesOf(SAVED_RECORD_SOURCES);

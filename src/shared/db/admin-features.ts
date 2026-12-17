import * as v from "valibot";
import { decrypt, encrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { enabledFeaturesAreValidSql } from "#db/admin-feature-sql.ts";
import {
  executeBatchWithoutCacheInvalidation,
  queryOnePrimary,
  requireOnePrimary,
  resultRows,
} from "#db/client.ts";
import { abortUnless } from "#db/guarded-writes.ts";
import { invalidateListingsCache } from "#db/listings/records.ts";
import { notNullGuardFailure } from "#db/query.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsVersionIncrement } from "#db/settings/cache.ts";
import {
  type BooleanJsonField,
  booleanJsonField,
} from "#db/settings/json-field.ts";
import {
  publishStoredSetting,
  syncStoredSetting,
} from "#db/settings/raw-writes.ts";
import { settingsRead } from "#db/settings/read.ts";
import { setSnapshotField } from "#db/settings/snapshot.ts";
import { type SqlStatement, sql, sqlCommas, sqlLiteral } from "#db/sql.ts";
import { liveHoldRows } from "#db/stock/hold-reads.ts";
import { update } from "#db/write.ts";
import { range } from "#fp";
import {
  ADMIN_FEATURES,
  ADMIN_FEATURES_BY_KEY,
  type AdminFeatureDefinition,
  type AdminFeatureKey,
  type EnabledFeatures,
  parseEnabledFeatures,
  serializeEnabledFeatures,
  setFeatureEnabled,
} from "#shared/admin-features.ts";
import {
  parseListingDefaults,
  serializeListingDefaults,
} from "#shared/listing-defaults.ts";
import { requireValue } from "#shared/required-value.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { todayDateInTz } from "#shared/timezone.ts";

const StoredValueSchema = v.object({ value: v.string() });
const JSON_WRITE_ATTEMPTS = 8;

const requireSettingCondition = abortUnless(
  sql`settings (key, value)`,
  sql`${"__required_setting_condition__"}, NULL`,
);

const initialFeatureValue = (key: AdminFeatureKey, enabled: boolean): string =>
  serializeEnabledFeatures(
    setFeatureEnabled(parseEnabledFeatures(""), key, enabled),
  );

const featureField = (
  key: AdminFeatureKey,
  enabled: boolean,
): BooleanJsonField =>
  booleanJsonField(
    CONFIG_KEYS.ENABLED_FEATURES,
    initialFeatureValue(key, enabled),
    `$.${key}`,
    enabled,
  );

const featureUsageSql = (feature: AdminFeatureDefinition) => {
  if (feature.key !== "warehouse") return feature.inUseSql;
  const holds = liveHoldRows(todayDateInTz(settingsRead.timezone));
  return sql`${feature.inUseSql} OR ${holds.exists()}`;
};

const usageJsonEntry = (feature: AdminFeatureDefinition): SqlStatement =>
  sql`${sqlLiteral(feature.key)}, json(IIF(${featureUsageSql(feature) ?? sql`FALSE`}, 'true', 'false'))`;

/** Read every feature's usage in one database round trip. Money deliberately
 * has no usage rule: its switch only controls display and is always changeable. */
export const getAdminFeatureUsage = async (): Promise<EnabledFeatures> => {
  const row = v.parse(
    StoredValueSchema,
    await queryOnePrimary<unknown>(
      sql`SELECT json_object(${sqlCommas(ADMIN_FEATURES.map(usageJsonEntry))}) AS value`,
    ),
  );
  return parseEnabledFeatures(row.value);
};

const featureWriteStatement = (
  key: AdminFeatureKey,
  enabled: boolean,
  when: SqlStatement,
): SqlStatement => featureField(key, enabled).statement(when);

const syncFeatureSetting = (stored: string): void =>
  publishStoredSetting(CONFIG_KEYS.ENABLED_FEATURES, stored);

const writeAdminFeatureEnabled = async (
  key: AdminFeatureKey,
  enabled: boolean,
): Promise<boolean> => {
  const inUseSql = enabled ? null : featureUsageSql(ADMIN_FEATURES_BY_KEY[key]);
  const stored = await featureField(key, enabled).write(
    inUseSql === null ? sql`TRUE` : sql`NOT (${inUseSql})`,
    parseEnabledFeatures,
  );
  if (stored === null) return false;
  return true;
};

/** The stored listing defaults, and the new value when it changes. A change
 *  needs a stored value to change. */
type PreparedLogisticsDefault =
  | { current: string | null; nextEncrypted: null; nextPlain: null }
  | { current: string; nextEncrypted: string; nextPlain: string };

const prepareLogisticsDefault = async (): Promise<PreparedLogisticsDefault> => {
  const result = await queryOnePrimary<unknown>(
    sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.LISTING_DEFAULTS}`,
  );
  if (result === null) {
    return { current: null, nextEncrypted: null, nextPlain: null };
  }
  const current = v.parse(StoredValueSchema, result).value;
  const defaults = parseListingDefaults(
    await decrypt(current as EnvKeyEncrypted),
  );
  if (defaults.usesLogistics === undefined) {
    return { current, nextEncrypted: null, nextPlain: null };
  }
  delete defaults.usesLogistics;
  const nextPlain = serializeListingDefaults(defaults);
  return {
    current,
    nextEncrypted: await encrypt(nextPlain),
    nextPlain,
  };
};

const listingDefaultsUnchanged = (current: string | null): SqlStatement =>
  current === null
    ? sql`NOT EXISTS (
          SELECT 1 FROM settings WHERE key = ${sqlLiteral(CONFIG_KEYS.LISTING_DEFAULTS)}
        )`
    : sql`EXISTS (
          SELECT 1 FROM settings
          WHERE key = ${sqlLiteral(CONFIG_KEYS.LISTING_DEFAULTS)} AND value = ${current}
        )`;

const logisticsDisableStatements = (
  prepared: PreparedLogisticsDefault,
): { featureResultIndex: number; statements: SqlStatement[] } => {
  const unchanged = listingDefaultsUnchanged(prepared.current);
  const statements: SqlStatement[] = [requireSettingCondition(unchanged)];
  if (prepared.nextEncrypted !== null) {
    statements.push(
      update(tables.settings, { value: prepared.nextEncrypted }).where({
        key: CONFIG_KEYS.LISTING_DEFAULTS,
        value: prepared.current,
      }),
    );
  }
  statements.push(
    requireSettingCondition(
      sql`NOT (${ADMIN_FEATURES_BY_KEY.logistics.inUseSql})`,
    ),
  );
  statements.push(featureWriteStatement("logistics", false, sql`TRUE`));
  statements.push(
    requireSettingCondition(sql`EXISTS (
      SELECT 1 FROM settings
      WHERE key = ${sqlLiteral(CONFIG_KEYS.ENABLED_FEATURES)}
        AND ${enabledFeaturesAreValidSql(sql`value`)}
    )`),
  );
  const featureResultIndex = statements.length;
  statements.push(
    sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.ENABLED_FEATURES}`,
    settingsVersionIncrement(),
  );
  return { featureResultIndex, statements };
};

const syncLogisticsDisable = (
  prepared: PreparedLogisticsDefault,
  storedFeatures: string,
): void => {
  if (prepared.nextEncrypted !== null && prepared.nextPlain !== null) {
    const nextEncrypted = prepared.nextEncrypted;
    syncStoredSetting(CONFIG_KEYS.LISTING_DEFAULTS, (values) =>
      values.set(CONFIG_KEYS.LISTING_DEFAULTS, nextEncrypted),
    );
    setSnapshotField(CONFIG_KEYS.LISTING_DEFAULTS, prepared.nextPlain);
    invalidateListingsCache();
  }
  syncFeatureSetting(storedFeatures);
};

const saveLogisticsDisable = async (
  prepared: PreparedLogisticsDefault,
): Promise<void> => {
  const { featureResultIndex, statements } =
    logisticsDisableStatements(prepared);
  const results = await executeBatchWithoutCacheInvalidation(statements);
  const row = v.parse(
    StoredValueSchema,
    resultRows<unknown>(
      requireValue(
        results[featureResultIndex],
        "Enabled features result missing",
      ),
    )[0],
  );
  syncLogisticsDisable(prepared, row.value);
};

const validateStoredFeatureSetting = async (): Promise<void> => {
  const stored = await requireOnePrimary<unknown>(
    sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.ENABLED_FEATURES}`,
  );
  const row = v.parse(StoredValueSchema, stored);
  parseEnabledFeatures(row.value);
};

const disableLogisticsFeature = async (): Promise<boolean> => {
  for (const _attempt of range(0, JSON_WRITE_ATTEMPTS)) {
    const prepared = await prepareLogisticsDefault();
    try {
      await saveLogisticsDisable(prepared);
      return true;
    } catch (error) {
      if (!notNullGuardFailure(error, "settings.value")) throw error;
      await validateStoredFeatureSetting();
      if ((await prepareLogisticsDefault()).current !== prepared.current) {
        continue;
      }
      return false;
    }
  }
  throw new Error("Listing defaults changed too often to disable Logistics");
};

/** Read the stored enabled-features JSON inside a transaction so writes
 *  serialize against a concurrent feature switch. */
export const enabledFeaturesSettingQuery = () =>
  from(tables.settings)
    .where({ key: CONFIG_KEYS.ENABLED_FEATURES })
    .pick("value");

/** Whether Warehouse is enabled according to `enabledFeaturesSettingQuery`. */
export const isWarehouseEnabledFromRows = (
  rows: readonly { readonly value: string }[],
): boolean => parseEnabledFeatures(rows[0]?.value ?? "").warehouse;

/** Change one feature without replacing other feature choices that were
 * saved at the same time. Logistics also removes its listing default in the
 * same transaction when it is disabled. */
export const setAdminFeatureEnabled = (
  key: AdminFeatureKey,
  enabled: boolean,
): Promise<boolean> =>
  key === "logistics" && !enabled
    ? disableLogisticsFeature()
    : writeAdminFeatureEnabled(key, enabled);

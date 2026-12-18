import * as v from "valibot";
import { storedFeatureEnabledSql } from "#db/admin-feature-sql.ts";
import { sql, sqlCommas, sqlName } from "#db/sql.ts";
import {
  ADMIN_FEATURES_BY_KEY,
  parseEnabledFeatures,
  serializeEnabledFeatures,
} from "#shared/admin-features.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { schemaMigration } from "./define.ts";
import {
  SAVED_RECORD_FEATURES,
  SAVED_RECORD_TRIGGER_NAMES,
} from "./schema/admin-feature-triggers.ts";

const MissingSavedFeaturesSchema = v.object({
  ...v.entriesFromList(
    SAVED_RECORD_FEATURES,
    v.union([v.literal(0), v.literal(1)]),
  ),
  configured: v.string(),
});

export default schemaMigration(
  "2026-12-20_saved_feature_records",
  "Keep Warehouse, Categories and Invoices on for saved records.",
  { triggers: SAVED_RECORD_TRIGGER_NAMES },
  async ({ getDb }) => {
    const checks = SAVED_RECORD_FEATURES.map(
      (feature) =>
        sql`((${ADMIN_FEATURES_BY_KEY[feature].inUseSql}) AND NOT ${storedFeatureEnabledSql(feature)}) AS ${sqlName(feature)}`,
    );
    const result = await getDb().execute(sql`
      SELECT
        ${sqlCommas(checks)},
        COALESCE(
          (
            SELECT value FROM settings
            WHERE key = ${CONFIG_KEYS.ENABLED_FEATURES}
            LIMIT 1
          ),
          ''
        ) AS configured
    `);
    const row = v.parse(MissingSavedFeaturesSchema, result.rows[0]);
    const missing = SAVED_RECORD_FEATURES.filter(
      (feature) => row[feature] === 1,
    );
    if (missing.length === 0) return;
    const repaired = {
      ...parseEnabledFeatures(row.configured),
      ...Object.fromEntries(missing.map((feature) => [feature, true])),
    };
    // The migration batch publishes the settings version for this repair.
    await getDb().execute(
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${serializeEnabledFeatures(repaired)})`,
    );
  },
);

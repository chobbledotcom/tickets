import { storedFeatureEnabledSql } from "#db/admin-feature-sql.ts";
import { sql, sqlJoin } from "#db/sql.ts";
import { ADMIN_FEATURES_BY_KEY } from "#shared/admin-features.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { schemaMigration } from "./define.ts";
import {
  SAVED_RECORD_FEATURES,
  SAVED_RECORD_TRIGGER_NAMES,
} from "./schema/admin-feature-triggers.ts";

export default schemaMigration(
  "2026-12-20_saved_feature_records",
  "Keep Warehouse, Categories and Invoices on for saved records.",
  { triggers: SAVED_RECORD_TRIGGER_NAMES },
  async ({ getDb }) => {
    const missing = SAVED_RECORD_FEATURES.map(
      (feature) => sql`SELECT ${feature} AS feature
        WHERE (${ADMIN_FEATURES_BY_KEY[feature].inUseSql})
          AND NOT ${storedFeatureEnabledSql(feature)}`,
    );
    // The migration batch publishes the settings version for this repair.
    await getDb().execute(sql`
      INSERT INTO settings (key, value)
      SELECT ${CONFIG_KEYS.ENABLED_FEATURES}, json_group_object(feature, json('true'))
        FROM (${sqlJoin(missing, sql` UNION ALL `)}) AS missingFeature
        HAVING COUNT(*) > 0
      ON CONFLICT(key) DO UPDATE SET value = json_patch(settings.value, excluded.value)
    `);
  },
);

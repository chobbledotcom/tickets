import * as v from "valibot";
import { storedFeatureEnabledSql } from "#db/admin-feature-sql.ts";
import { withTransaction } from "#db/client.ts";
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

const MissingSavedFeaturesSchema = v.object(
  v.entriesFromList(
    SAVED_RECORD_FEATURES,
    v.union([v.literal(0), v.literal(1)]),
  ),
);

const StoredFeaturesRowSchema = v.object({
  configured: v.string(),
});

const missingFeaturesQuery = () => {
  const checks = SAVED_RECORD_FEATURES.map(
    (feature) =>
      sql`((${ADMIN_FEATURES_BY_KEY[feature].inUseSql}) AND NOT ${storedFeatureEnabledSql(feature)}) AS ${sqlName(feature)}`,
  );
  return sql`SELECT ${sqlCommas(checks)}`;
};

const missingFeaturesFrom = (raw: unknown) => {
  const row = v.parse(MissingSavedFeaturesSchema, raw);
  return SAVED_RECORD_FEATURES.filter((feature) => row[feature] === 1);
};

export default schemaMigration(
  "2026-12-20_saved_feature_records",
  "Keep Warehouse, Categories, Invoices and Questions on for saved records.",
  { triggers: SAVED_RECORD_TRIGGER_NAMES },
  async () => {
    await withTransaction(
      async (tx) => {
        const [missingResult, storedResult] = await tx.batch([
          missingFeaturesQuery(),
          sql`
            SELECT COALESCE(
              (
                SELECT value FROM settings
                WHERE key = ${CONFIG_KEYS.ENABLED_FEATURES}
                LIMIT 1
              ),
              ''
            ) AS configured
          `,
        ]);
        const missing = missingFeaturesFrom(missingResult.rows[0]);
        if (missing.length === 0) return;
        const { configured } = v.parse(
          StoredFeaturesRowSchema,
          storedResult.rows[0],
        );
        const repaired = {
          ...parseEnabledFeatures(configured),
          ...Object.fromEntries(missing.map((feature) => [feature, true])),
        };
        // The migration batch publishes the settings version for this repair.
        await tx.execute(
          sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${serializeEnabledFeatures(repaired)})`,
        );
      },
      { invalidateCaches: false },
    );
  },
);

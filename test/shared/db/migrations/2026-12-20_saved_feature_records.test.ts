import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql, sqlName } from "#db/sql.ts";
import { parseEnabledFeatures } from "#shared/admin-features.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { SAVED_FEATURE_RECORDS } from "#test/shared/db/feature-records.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  appliedMigrationIds,
  runUpgradeFromRelease,
} from "#test-utils/migrations.ts";
import { runWriteBatch } from "#test-utils/raw-db.ts";
import {
  featuresOn,
  settingValue,
  withFeatureWriteFailure,
} from "#test-utils/settings.ts";

const ID = "2026-12-20_saved_feature_records";
const upgrade = () =>
  runUpgradeFromRelease("Allow service events without linked listings.", ID);

const dropTriggers = SAVED_FEATURE_RECORDS.map(
  ({ table }) =>
    sql`DROP TRIGGER ${sqlName(`trg_admin_feature_${table}_insert`)}`,
);

const stored = () => settingValue(CONFIG_KEYS.ENABLED_FEATURES);

describeWithEnv("db > migrations > saved feature records", { db: true }, () => {
  it("repairs only features in use and keeps other choices on replay", async () => {
    await runWriteBatch([
      ...dropTriggers,
      ...SAVED_FEATURE_RECORDS.map(({ insert }) => insert),
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, '{"money":true,"site":false,"categories":false,"warehouse":false}')`,
    ]);
    const version = Number(await settingValue(CONFIG_KEYS.SETTINGS_VERSION));

    await upgrade();

    expect(await appliedMigrationIds()).toContain(ID);
    expect(Number(await settingValue(CONFIG_KEYS.SETTINGS_VERSION))).toBe(
      version + 1,
    );
    const repaired = await stored();
    expect(JSON.parse(repaired)).toEqual(
      featuresOn("categories", "invoices", "money", "warehouse"),
    );
    await withFeatureWriteFailure(upgrade);
    expect(await stored()).toBe(repaired);
  });

  for (const { feature, insert, table } of SAVED_FEATURE_RECORDS) {
    it(`finds existing ${table} without a stored feature list`, async () => {
      await runWriteBatch([
        ...dropTriggers,
        sql`DELETE FROM settings WHERE key = ${CONFIG_KEYS.ENABLED_FEATURES}`,
        insert,
      ]);

      await upgrade();

      const saved = await stored();
      expect(JSON.parse(saved)).toEqual(featuresOn(feature));
      expect(parseEnabledFeatures(saved)).toEqual(featuresOn(feature));
    });
  }
});

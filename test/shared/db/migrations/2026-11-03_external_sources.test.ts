import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import externalSourcesMigration from "#db/migrations/2026-11-03_external_sources.ts";
import { applySchemaChanges, syncIndexes } from "#db/migrations/schema-sync.ts";
import { initDb, LATEST_UPDATE } from "#db/migrations.ts";
import { CONFIG_KEYS } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { parseEnabledFeatures } from "#shared/admin-features.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  buildMigrationContext,
  settingsValueOrNull,
  simulateUpgradeFromRelease,
} from "#test-utils/migrations.ts";

const context = buildMigrationContext({ applySchemaChanges, syncIndexes });

const runMigration = (): Promise<void> =>
  externalSourcesMigration(context).up();

/** The feature setting the release before this migration stored: every key but
 *  the one this migration adds. */
const settingFromPreviousRelease = (): string => {
  const { externalSources: _newFeature, ...previousFeatures } =
    parseEnabledFeatures("");
  return JSON.stringify({ ...previousFeatures, money: true });
};

const storeFeatures = async (value: string): Promise<void> => {
  await execute(
    sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${value})`,
  );
};

const storedFeatures = async () => {
  const stored = await settingsValueOrNull(CONFIG_KEYS.ENABLED_FEATURES);
  if (stored === null) throw new Error("enabled_features was not stored");
  return parseEnabledFeatures(stored);
};

describeWithEnv(
  "db > migrations > 2026-11-03_external_sources",
  { db: true },
  () => {
    test("declares its identity, tables, and indexes", () => {
      const migration = externalSourcesMigration(context);
      expect({
        description: migration.description,
        id: migration.id,
        requires: migration.requires,
      }).toEqual({
        description:
          "Add the external sources directory, its links to records, and the feature that shows it",
        id: "2026-11-03_external_sources",
        requires: {
          indexes: [
            "idx_external_source_links_lookup",
            "idx_external_source_links_external",
            "idx_external_source_links_target",
          ],
          newTables: ["external_sources", "external_source_links"],
        },
      });
    });

    test("adds the feature as off to a setting written before this release", async () => {
      await storeFeatures(settingFromPreviousRelease());

      await runMigration();

      expect(await storedFeatures()).toEqual({
        ...parseEnabledFeatures(""),
        money: true,
      });
    });

    test("keeps a stored choice for the feature", async () => {
      await storeFeatures(
        JSON.stringify({ ...parseEnabledFeatures(""), externalSources: true }),
      );

      await runMigration();

      expect(await storedFeatures()).toEqual({
        ...parseEnabledFeatures(""),
        externalSources: true,
      });
    });

    test("runs on a site upgrading from the previous release", async () => {
      await storeFeatures(settingFromPreviousRelease());
      await simulateUpgradeFromRelease(
        "Store every listing's contact fields as trimmed, comma-joined tokens.",
        "2026-11-03_external_sources",
      );

      await initDb();

      expect(await storedFeatures()).toEqual({
        ...parseEnabledFeatures(""),
        money: true,
      });
      expect(await settingsValueOrNull("latest_db_update")).toBe(LATEST_UPDATE);
    });

    test("widens installed link kinds without losing stored links or indexes", async () => {
      await execute(sql`DROP TABLE external_source_links`);
      await execute(sql`
        CREATE TABLE external_source_links (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created TEXT NOT NULL,
          source_id INTEGER NOT NULL,
          link_type TEXT NOT NULL CHECK (link_type IN ('attendee', 'listing', 'group')),
          link_id INTEGER NOT NULL,
          external_id TEXT,
          external_id_index TEXT CHECK ((external_id_index IS NULL) = (external_id IS NULL))
        )
      `);
      await syncIndexes();
      await execute(sql`
        INSERT INTO external_source_links
          (id, created, source_id, link_type, link_id, external_id, external_id_index)
        VALUES
          (13, '2026-11-03', 2, 'attendee', 3, 'hyb:1:sealed', 'blind-index'),
          (14, '2026-11-04', 2, 'listing', 4, NULL, NULL),
          (15, '2026-11-05', 2, 'group', 5, 'hyb:1:other', 'other-index')
      `);
      const oldLinks = sql`SELECT * FROM external_source_links ORDER BY id`;
      const previous = await execute(oldLinks);
      const addReviewLink = sql`
        INSERT INTO external_source_links (created, source_id, link_type, link_id)
        VALUES ('2026-12-03', 2, 'review', 7)
      `;
      await expect(execute(addReviewLink)).rejects.toThrow("CHECK constraint");
      await simulateUpgradeFromRelease(
        "Add the external sources directory, its links to records, and the feature that shows it.",
        "2026-12-03_external_review_links",
      );

      await initDb();

      expect((await execute(oldLinks)).rows).toEqual(previous.rows);
      const indexes = await execute(sql`
        SELECT name FROM sqlite_master
        WHERE tbl_name = 'external_source_links' AND type = 'index' ORDER BY name
      `);
      expect(indexes.rows.map((row) => row.name)).toEqual([
        "idx_external_source_links_external",
        "idx_external_source_links_lookup",
        "idx_external_source_links_target",
      ]);
      await execute(addReviewLink);
      expect((await execute(oldLinks)).rows.at(-1)?.link_type).toBe("review");
      expect(await settingsValueOrNull("latest_db_update")).toBe(LATEST_UPDATE);
    });
  },
);

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  openWalks,
  scopeOf,
  selectionOf,
} from "#test/blackbox/attributes/support.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  indexExists,
  runUpgradeFromRelease,
  tableExists,
} from "#test-utils/migrations.ts";
import { runWrite } from "#test-utils/raw-db.ts";

/** The table that held the selected options of listings before this
 *  migration, with the rows that the new table holds now. */
const restoreOldTable = async (): Promise<void> => {
  await runWrite(
    sql`CREATE TABLE listing_attribute_options (
          listing_id INTEGER NOT NULL, option_id INTEGER NOT NULL)`,
  );
  await runWrite(
    sql`INSERT INTO listing_attribute_options (listing_id, option_id)
          SELECT entity_id, option_id FROM attribute_option_links`,
  );
};

/** Put the tables back to how a site stood before the migration. */
const removeLinksAndScope = async (): Promise<void> => {
  await restoreOldTable();
  await runWrite(sql`DROP TABLE attribute_option_links`);
  await runWrite(sql`ALTER TABLE attributes DROP COLUMN scope`);
};

const SITES: [string, () => Promise<void>][] = [
  ["that holds the old table", removeLinksAndScope],
  ["whose last run stopped between the copy and the drop", restoreOldTable],
  ["that never had the old table", () => Promise.resolve()],
];

describeWithEnv(
  "db > migrations > attribute option links",
  { db: true },
  () => {
    for (const [site, prepare] of SITES) {
      it(`keeps each option that a listing selected, once, on a site ${site}`, async () => {
        const { api, hike, level, pace, run, walk } = await openWalks();
        await prepare();

        await runUpgradeFromRelease(
          "Backfill booking-level answer snapshots for older bookings.",
          "2026-12-07_attribute_option_links",
        );

        expect(
          await Promise.all([walk, run, hike].map((l) => selectionOf(api, l))),
        ).toEqual([
          [pace.optionId],
          [level.optionId],
          [pace.optionId, level.optionId],
        ]);
        expect(await scopeOf(api, pace.id)).toBe("listing");
        expect([
          await tableExists("listing_attribute_options"),
          await indexExists("idx_attribute_option_links_unique"),
          await indexExists("idx_attribute_option_links_option"),
        ]).toEqual([false, true, true]);
      });
    }
  },
);

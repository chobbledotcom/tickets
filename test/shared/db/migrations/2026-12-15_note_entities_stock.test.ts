import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE =
  "Add stock item listing links. One stock item can fulfill many listings with a per-listing quantity required, and one listing can draw from many stock items.";
const MIGRATION_ID = "2026-12-15_note_entities_stock";

describeWithEnv("db > migrations > stock note entities", { db: true }, () => {
  it("rebuilds system_notes to accept stock_item and stock_location notes while preserving existing rows", async () => {
    await runWrite(sql`DROP TABLE system_notes`);
    await runWrite(sql`CREATE TABLE system_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('attendee', 'group', 'listing')),
      entity_id INTEGER NOT NULL,
      type TEXT NOT NULL DEFAULT 'system' CHECK (type IN ('system', 'owner')),
      note TEXT NOT NULL,
      system_name TEXT CHECK (
        system_name IS NULL OR (type = 'system' AND system_name GLOB 'system-note:1:?*')
      ),
      created TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    await runWrite(
      sql`INSERT INTO system_notes (entity_type, entity_id, type, note) VALUES ('listing', 2, 'owner', 'kept')`,
    );

    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    await runWrite(
      sql`INSERT INTO system_notes (entity_type, entity_id, type, note, created) VALUES ('stock_item', 5, 'owner', 'about item', '2026-12-15T00:00:00.000Z')`,
    );
    await runWrite(
      sql`INSERT INTO system_notes (entity_type, entity_id, type, note, created) VALUES ('stock_location', 6, 'owner', 'about bin', '2026-12-15T00:00:00.000Z')`,
    );

    const result = await rawDbClient().execute(
      "SELECT entity_type, note FROM system_notes ORDER BY id",
    );
    expect(
      result.rows.map((row) => ({
        entity_type: row.entity_type,
        note: row.note,
      })),
    ).toEqual([
      { entity_type: "listing", note: "kept" },
      { entity_type: "stock_item", note: "about item" },
      { entity_type: "stock_location", note: "about bin" },
    ]);
  });
});

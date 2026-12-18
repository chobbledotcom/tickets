import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { hire, SAT } from "#test/blackbox/stock/allocations/helpers.ts";
import {
  addItem,
  changeItem,
  historyOf,
  itemBody,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { indexExists, runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE = "Add the status of a stock item and its history.";
const MIGRATION_ID = "2026-12-12_stock_movement_locations";

/** Put stock_movements back to how a site stood after 2026-12-11_stock_item_status:
 *  no location columns, and a CHECK that accepts only receive and status_change. */
const downgradeToPreMoveHistory = async (): Promise<void> => {
  await runWrite(sql`
    CREATE TABLE stock_movements_old (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created TEXT NOT NULL,
      stock_item_id INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('receive', 'status_change')),
      from_status TEXT CHECK (from_status IN ('available', 'reserved', 'checked_out', 'in_transit', 'maintenance', 'damaged', 'missing', 'retired')),
      to_status TEXT NOT NULL CHECK (to_status IN ('available', 'reserved', 'checked_out', 'in_transit', 'maintenance', 'damaged', 'missing', 'retired'))
    )
  `);
  await runWrite(sql`
    INSERT INTO stock_movements_old (id, created, stock_item_id, kind, from_status, to_status)
    SELECT id, created, stock_item_id, kind, from_status, to_status
    FROM stock_movements
  `);
  await runWrite(sql`DROP TABLE stock_movements`);
  await runWrite(
    sql`ALTER TABLE stock_movements_old RENAME TO stock_movements`,
  );
  await runWrite(
    sql`CREATE INDEX idx_stock_movements_item ON stock_movements(stock_item_id)`,
  );
};

describeWithEnv(
  "db > migrations > stock movement locations",
  { db: true },
  () => {
    it("rebuilds an upgraded site so its history accepts moves and keeps prior rows", async () => {
      const room = await hire("Tent hire");
      const second = await addLocation(room.api, ["bin", "B2"]);
      const tent = await addItem(room.api, itemBody(room));
      const order = await room.book("Alice", SAT);
      await room.reserve(order, tent);
      await downgradeToPreMoveHistory();

      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

      const moved = savedItem(
        await changeItem(room.api, tent.id, {
          location_id: second.id,
          revision: 2,
        }),
      );
      expect(moved.location_id).toBe(second.id);
      expect(await indexExists("idx_stock_movements_item")).toBe(true);
      expect(await historyOf(room.app, tent.id)).toEqual([
        ["Moved", "B1", "B2"],
        ["Status changed", "Available", "Reserved"],
        ["Added", "—", "—"],
      ]);
    });

    it("keeps recorded locations when the migration runs again", async () => {
      const room = await stockRoom();
      const second = await addLocation(room.api, ["bin", "B2"]);
      const tent = await addItem(room.api, itemBody(room));
      await changeItem(room.api, tent.id, {
        location_id: second.id,
        revision: tent.revision,
      });

      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

      expect(await indexExists("idx_stock_movements_item")).toBe(true);
      expect(await historyOf(room.app, tent.id)).toEqual([
        ["Moved", "B1", "B2"],
        ["Added", "—", "B1"],
      ]);
    });

    it("refuses malformed movement rows at the database layer", async () => {
      const room = await stockRoom();
      const second = await addLocation(room.api, ["bin", "B2"]);
      const tent = await addItem(room.api, itemBody(room));
      const badRows = [
        sql`INSERT INTO stock_movements (created, stock_item_id, kind, from_status, to_status, from_location_id, to_location_id)
          VALUES ('2026-12-12T00:00:00.000Z', ${tent.id}, 'move', 'available', 'available', ${room.bin.id}, ${room.bin.id})`,
        sql`INSERT INTO stock_movements (created, stock_item_id, kind, from_status, to_status, from_location_id, to_location_id)
          VALUES ('2026-12-12T00:00:00.000Z', ${tent.id}, 'move', 'available', 'damaged', ${room.bin.id}, ${second.id})`,
        sql`INSERT INTO stock_movements (created, stock_item_id, kind, from_status, to_status, from_location_id, to_location_id)
          VALUES ('2026-12-12T00:00:00.000Z', ${tent.id}, 'status_change', 'available', 'reserved', ${room.bin.id}, NULL)`,
        sql`INSERT INTO stock_movements (created, stock_item_id, kind, from_status, to_status, from_location_id, to_location_id)
          VALUES ('2026-12-12T00:00:00.000Z', ${tent.id}, 'receive', NULL, 'available', ${room.bin.id}, ${second.id})`,
      ];
      for (const statement of badRows) {
        await expect(runWrite(statement)).rejects.toThrow(
          "CHECK constraint failed",
        );
      }
    });
  },
);

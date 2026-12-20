import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  listedItems,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  appliedMigrationIds,
  indexExists,
  runUpgradeFromRelease,
  settingsValueOrNull,
  simulateUpgradeFromRelease,
  tableExists,
} from "#test-utils/migrations.ts";
import { rawDbClient, runWrite, runWriteBatch } from "#test-utils/raw-db.ts";

const PREVIOUS = "Allow service events without linked listings.";
const ID = "2026-12-20_named_stock_holds";

describeWithEnv("stock hold storage", { db: true }, () => {
  it("enforces the hold interval, quantity, outcome and unique retry key on a fresh site", async () => {
    const room = await stockRoom();
    const item = await addBulkItem(room);
    const other = await addItem(room.api, itemBody(room));
    const hold = await placeHold(room.api, item);
    const second = await placeHold(room.api, other);
    for (const statement of [
      sql`UPDATE stock_holds SET quantity = 0 WHERE id = ${hold.id}`,
      sql`UPDATE stock_holds SET last_day = '0001-01-01' WHERE id = ${hold.id}`,
      sql`UPDATE stock_holds SET outcome = 'expired' WHERE id = ${hold.id}`,
    ]) {
      await expect(runWrite(statement)).rejects.toThrow(
        "CHECK constraint failed",
      );
    }
    await expect(
      runWrite(sql`UPDATE stock_holds SET idempotency_key =
        (SELECT idempotency_key FROM stock_holds WHERE id = ${second.id})
        WHERE id = ${hold.id}`),
    ).rejects.toThrow("UNIQUE constraint failed: stock_holds.idempotency_key");
  });

  it("keeps Warehouse off and stock intact across the saved feature upgrade", async () => {
    const room = await stockRoom();
    const item = await addBulkItem(room);
    const feature = "/admin/features/warehouse";
    await room.app.submit(feature, { enabled: "false" });
    expect((await room.api.get(PATH)).status).toBe(403);

    await runUpgradeFromRelease(
      "Link stock pools to listings with a quantity per booking.",
      "2026-12-23_saved_feature_records",
    );

    expect((await room.api.get(PATH)).status).toBe(403);
    await room.app.submit(feature, { enabled: "true" });
    expect(await listedItems(room.api)).toEqual([item]);
  });

  it("upgrades stock in one request and keeps a named hold on a repeated upgrade", async () => {
    const room = await stockRoom();
    const item = await addBulkItem(room);
    const path = `${PATH}/${item.id}/holds`;
    await runWrite(sql`DROP TABLE stock_holds`);
    await simulateUpgradeFromRelease(PREVIOUS, ID);
    expect(await room.api.get(path)).toEqual({
      body: { holds: [] },
      status: 200,
    });
    expect(await appliedMigrationIds()).toContain(ID);
    expect(await indexExists("idx_stock_holds_item_days")).toBe(true);
    expect(await indexExists("idx_stock_holds_open")).toBe(true);
    expect(await indexExists("idx_stock_holds_idempotency")).toBe(true);
    const hold = await placeHold(room.api, item);
    await runUpgradeFromRelease(PREVIOUS, ID);
    expect(await room.api.get(path)).toEqual({
      body: { holds: [hold] },
      status: 200,
    });
    expect(await listedItems(room.api)).toEqual([
      { ...item, status: "reserved" },
    ]);
  });

  it("leaves a manual reservation intact until staff release it in the previous version", async () => {
    const room = await stockRoom();
    const item = await addBulkItem(room);
    await runWriteBatch([
      sql`DROP TABLE stock_holds`,
      sql`UPDATE stock_items SET status = 'reserved' WHERE id = ${item.id}`,
    ]);
    await expect(runUpgradeFromRelease(PREVIOUS, ID)).rejects.toThrow(
      `Release the reservation for stock item ${item.id} in the previous version before the upgrade.`,
    );
    expect(await appliedMigrationIds()).not.toContain(ID);
    expect(await tableExists("stock_holds")).toBe(false);
    expect(await settingsValueOrNull("migration_lock")).toBeNull();
    const stored = await rawDbClient().execute(
      sql`SELECT status, revision, quantity FROM stock_items WHERE id = ${item.id}`,
    );
    expect(stored.rows).toEqual([
      { quantity: item.quantity, revision: item.revision, status: "reserved" },
    ]);
    await runWrite(
      sql`UPDATE stock_items SET status = 'available' WHERE id = ${item.id}`,
    );
    expect(await listedItems(room.api)).toEqual([item]);
    expect(await appliedMigrationIds()).toContain(ID);
  });
});

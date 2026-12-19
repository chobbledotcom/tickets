import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { addBulkItem, stockRoom } from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { indexExists, runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE = "Add named stock holds.";
const MIGRATION_ID = "2026-12-21_stock_pools";

describeWithEnv("db > migrations > stock pools", { db: true }, () => {
  it("adds stock_pools, stock_items.pool_id and their indexes", async () => {
    const room = await stockRoom();
    const chairs = await addBulkItem(room, { quantity: 10, sku: "CHR-1" });

    // Simulate a pre-migration database without the table or column.
    await runWrite(sql`DROP INDEX IF EXISTS idx_stock_items_pool`);
    await runWrite(sql`ALTER TABLE stock_items DROP COLUMN pool_id`);
    await runWrite(sql`DROP TABLE stock_pools`);

    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    expect(await indexExists("idx_stock_pools_name")).toBe(true);
    expect(await indexExists("idx_stock_items_pool")).toBe(true);

    await runWrite(
      sql`INSERT INTO stock_pools (name, name_index) VALUES ('sealed-tent', 'idx-tent')`,
    );
    await expect(
      runWrite(
        sql`INSERT INTO stock_pools (name, name_index) VALUES ('sealed-tent-2', 'idx-tent')`,
      ),
    ).rejects.toThrow("UNIQUE constraint failed");

    const poolRow = await rawDbClient().execute({
      args: ["idx-tent"],
      sql: "SELECT id FROM stock_pools WHERE name_index = ? LIMIT 1",
    });
    const poolId = Number(poolRow.rows[0]?.id);

    await runWrite(
      sql`UPDATE stock_items SET pool_id = ${poolId} WHERE id = ${chairs.id}`,
    );
    await runWrite(
      sql`UPDATE stock_items SET pool_id = NULL WHERE id = ${chairs.id}`,
    );
  });
});

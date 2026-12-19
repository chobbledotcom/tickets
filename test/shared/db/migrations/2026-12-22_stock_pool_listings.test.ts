import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { stockRoom } from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { indexExists, runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE = "Add stock pools and optional membership.";
const MIGRATION_ID = "2026-12-22_stock_pool_listings";

describeWithEnv("db > migrations > stock pool listings", { db: true }, () => {
  it("adds stock_pool_listings with constraints and indexes", async () => {
    const room = await stockRoom();
    await runWrite(sql`DROP TABLE stock_pool_listings`);

    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    for (const indexName of [
      "idx_stock_pool_listings_pair",
      "idx_stock_pool_listings_listing",
    ]) {
      expect(await indexExists(indexName)).toBe(true);
    }

    await runWrite(
      sql`INSERT INTO stock_pools (name, name_index) VALUES ('sealed-pool', 'idx-pool')`,
    );
    const poolRow = await rawDbClient().execute({
      args: ["idx-pool"],
      sql: "SELECT id FROM stock_pools WHERE name_index = ? LIMIT 1",
    });
    const poolId = Number(poolRow.rows[0]?.id);

    await expect(
      runWrite(
        sql`INSERT INTO stock_pool_listings (pool_id, listing_id, quantity_required)
            VALUES (${poolId}, ${room.listing.id}, 0)`,
      ),
    ).rejects.toThrow("CHECK constraint failed");
    await runWrite(
      sql`INSERT INTO stock_pool_listings (pool_id, listing_id, quantity_required)
          VALUES (${poolId}, ${room.listing.id}, 2)`,
    );
    await expect(
      runWrite(
        sql`INSERT INTO stock_pool_listings (pool_id, listing_id, quantity_required)
            VALUES (${poolId}, ${room.listing.id}, 1)`,
      ),
    ).rejects.toThrow("UNIQUE constraint failed");
  });
});

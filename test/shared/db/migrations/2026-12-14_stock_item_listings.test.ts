import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  addBulkItem,
  stockRoomWithListing,
} from "#test/blackbox/stock-items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { indexExists, runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE = "Link stock items as accessories in a kit.";
const MIGRATION_ID = "2026-12-14_stock_item_listings";

describeWithEnv("db > migrations > stock item listings", { db: true }, () => {
  it("adds stock_item_listings with its CHECK rule and pair index", async () => {
    const room = await stockRoomWithListing("Festival Tent");
    const { secondListing } = room;
    const cables = await addBulkItem(room, { quantity: 10, sku: "CBL-1" });

    await runWrite(sql`DROP TABLE stock_item_listings`);
    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    expect(await indexExists("idx_stock_item_listings_pair")).toBe(true);
    expect(await indexExists("idx_stock_item_listings_listing")).toBe(true);

    // One stock item can link to two listings with different quantities.
    await runWrite(
      sql`INSERT INTO stock_item_listings (stock_item_id, listing_id, quantity_required)
          VALUES (${cables.id}, ${room.listing.id}, 2)`,
    );
    await runWrite(
      sql`INSERT INTO stock_item_listings (stock_item_id, listing_id, quantity_required)
          VALUES (${cables.id}, ${secondListing.id}, 4)`,
    );

    const rejected = [
      sql`INSERT INTO stock_item_listings (stock_item_id, listing_id, quantity_required)
          VALUES (${cables.id}, ${room.listing.id}, 1)`,
      sql`INSERT INTO stock_item_listings (stock_item_id, listing_id, quantity_required)
          VALUES (${cables.id}, ${secondListing.id}, 0)`,
    ];
    for (const bad of rejected) {
      await expect(runWrite(bad)).rejects.toThrow();
    }
  });
});

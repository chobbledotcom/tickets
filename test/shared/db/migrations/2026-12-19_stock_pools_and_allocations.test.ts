import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  addBulkItem,
  stockRoomWithListing,
} from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { indexExists, runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE =
  "Link stock items to multiple listings with quantities.";
const MIGRATION_ID = "2026-12-19_stock_pools_and_allocations";

describeWithEnv(
  "db > migrations > stock pools and allocations",
  { db: true },
  () => {
    it("adds stock_pools, stock_items.pool_id, stock_pool_listings, and stock_allocations with constraints and indexes", async () => {
      const room = await stockRoomWithListing("Bell Tent Hire");
      const chairs = await addBulkItem(room, { quantity: 10, sku: "CHR-1" });
      await bookTestAttendee([room.listing.id], "Alice", "alice@example.test");
      const bookingRow = await rawDbClient().execute({
        args: [room.listing.id],
        sql: "SELECT id FROM listing_attendees WHERE listing_id = ? LIMIT 1",
      });
      const listingAttendeeId = Number(bookingRow.rows[0]?.id);

      // Simulate a pre-migration database without the new tables or pool_id column.
      await runWrite(sql`DROP TABLE stock_allocations`);
      await runWrite(sql`DROP TABLE stock_pool_listings`);
      await runWrite(sql`DROP INDEX IF EXISTS idx_stock_items_pool`);
      await runWrite(sql`ALTER TABLE stock_items DROP COLUMN pool_id`);
      await runWrite(sql`DROP TABLE stock_pools`);

      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
      // Re-running is idempotent.
      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

      for (const indexName of [
        "idx_stock_pools_name",
        "idx_stock_items_pool",
        "idx_stock_pool_listings_pair",
        "idx_stock_pool_listings_listing",
        "idx_stock_allocations_item",
        "idx_stock_allocations_booking",
        "idx_stock_allocations_idempotency",
      ]) {
        expect(await indexExists(indexName)).toBe(true);
      }

      // stock_pools unique blind index.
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

      // stock_items.pool_id accepts NULL and an integer pool id.
      await runWrite(
        sql`UPDATE stock_items SET pool_id = ${poolId} WHERE id = ${chairs.id}`,
      );

      // stock_pool_listings CHECK >= 1 and pair uniqueness.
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

      // stock_allocations CHECK quantity >= 1, CHECK status, multiple NULL idempotency keys, unique non-null key.
      await expect(
        runWrite(
          sql`INSERT INTO stock_allocations (created, stock_item_id, listing_attendee_id, quantity, status, updated_at)
              VALUES ('2026-12-19T00:00:00Z', ${chairs.id}, ${listingAttendeeId}, 0, 'reserved', '2026-12-19T00:00:00Z')`,
        ),
      ).rejects.toThrow("CHECK constraint failed");
      await expect(
        runWrite(
          sql`INSERT INTO stock_allocations (created, stock_item_id, listing_attendee_id, quantity, status, updated_at)
              VALUES ('2026-12-19T00:00:00Z', ${chairs.id}, ${listingAttendeeId}, 1, 'bogus', '2026-12-19T00:00:00Z')`,
        ),
      ).rejects.toThrow("CHECK constraint failed");

      await runWrite(
        sql`INSERT INTO stock_allocations (created, stock_item_id, listing_attendee_id, quantity, status, updated_at, idempotency_key)
            VALUES ('2026-12-19T00:00:00Z', ${chairs.id}, ${listingAttendeeId}, 1, 'reserved', '2026-12-19T00:00:00Z', NULL)`,
      );
      await runWrite(
        sql`INSERT INTO stock_allocations (created, stock_item_id, listing_attendee_id, quantity, status, updated_at, idempotency_key)
            VALUES ('2026-12-19T00:00:01Z', ${chairs.id}, ${listingAttendeeId}, 1, 'returned', '2026-12-19T00:00:01Z', NULL)`,
      );
      await runWrite(
        sql`INSERT INTO stock_allocations (created, stock_item_id, listing_attendee_id, quantity, status, updated_at, idempotency_key)
            VALUES ('2026-12-19T00:00:02Z', ${chairs.id}, ${listingAttendeeId}, 2, 'reserved', '2026-12-19T00:00:02Z', 'alloc-key-1')`,
      );
      await expect(
        runWrite(
          sql`INSERT INTO stock_allocations (created, stock_item_id, listing_attendee_id, quantity, status, updated_at, idempotency_key)
              VALUES ('2026-12-19T00:00:03Z', ${chairs.id}, ${listingAttendeeId}, 2, 'reserved', '2026-12-19T00:00:03Z', 'alloc-key-1')`,
        ),
      ).rejects.toThrow("UNIQUE constraint failed");

      const plan = await rawDbClient().execute({
        args: ["alloc-key-1"],
        sql: "EXPLAIN QUERY PLAN SELECT id FROM stock_allocations WHERE idempotency_key = ? AND idempotency_key IS NOT NULL LIMIT 1",
      });
      expect(
        plan.rows.map((row) => String(row.detail ?? "")).join(" "),
      ).toContain("idx_stock_allocations_idempotency");
    });
  },
);

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { addBulkItem, stockRoom } from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { indexExists, runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE = "Add links between stock pools and listings.";
const MIGRATION_ID = "2026-12-23_stock_allocations";

describeWithEnv("db > migrations > stock allocations", { db: true }, () => {
  it("adds stock_allocations with constraints and indexes", async () => {
    const room = await stockRoom();
    const chairs = await addBulkItem(room, { quantity: 10, sku: "CHR-1" });
    await bookTestAttendee([room.listing.id], "Alice", "alice@example.test");
    const bookingRow = await rawDbClient().execute({
      args: [room.listing.id],
      sql: "SELECT id FROM listing_attendees WHERE listing_id = ? LIMIT 1",
    });
    const listingAttendeeId = Number(bookingRow.rows[0]?.id);

    await runWrite(sql`DROP TABLE stock_allocations`);

    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    for (const indexName of [
      "idx_stock_allocations_item",
      "idx_stock_allocations_booking",
      "idx_stock_allocations_active",
      "idx_stock_allocations_idempotency",
    ]) {
      expect(await indexExists(indexName)).toBe(true);
    }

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
});

import { queryOnePrimary } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { schemaMigration } from "./define.ts";
import type { MigrationBuilder } from "./types.ts";

const addHolds = schemaMigration(
  "2026-12-20_named_stock_holds",
  "Add named stock holds.",
  {
    indexes: [
      "idx_stock_holds_item_days",
      "idx_stock_holds_open",
      "idx_stock_holds_idempotency",
    ],
    newTables: ["stock_holds"],
  },
);

/** A manual reservation has no name or last day to copy into a hold. */
export default ((context) => {
  const migration = addHolds(context);
  return {
    ...migration,
    up: async () => {
      const allocations = await queryOnePrimary<{ name: string }>(sql`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name = 'stock_allocations'`);
      const reserved = await queryOnePrimary<{ id: number }>(
        allocations === null
          ? sql`
              SELECT stockItem.id FROM stock_items AS stockItem
              WHERE stockItem.status = 'reserved'
              ORDER BY stockItem.id LIMIT 1`
          : sql`
              SELECT stockItem.id FROM stock_items AS stockItem
              WHERE stockItem.status = 'reserved'
                AND NOT EXISTS (
                  SELECT 1 FROM stock_allocations AS stockAllocation
                  WHERE stockAllocation.stock_item_id = stockItem.id
                    AND stockAllocation.status IN ('reserved', 'checked_out')
                )
              ORDER BY stockItem.id LIMIT 1`,
      );
      if (reserved !== null) {
        throw new Error(
          `Release the reservation for stock item ${reserved.id} in the previous version before the upgrade.`,
        );
      }
      await migration.up();
    },
  };
}) satisfies MigrationBuilder;

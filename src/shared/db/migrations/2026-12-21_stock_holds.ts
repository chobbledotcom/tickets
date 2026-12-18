import { queryOnePrimary } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { schemaMigration } from "./define.ts";
import type { MigrationBuilder } from "./types.ts";

const addHolds = schemaMigration(
  "2026-12-21_stock_holds",
  "Record stock holds with a name, a quantity and a last day.",
  {
    indexes: [
      "idx_stock_holds_item_days",
      "idx_stock_holds_open",
      "idx_stock_holds_idempotency",
      "idx_stock_holds_allocation",
    ],
    newTables: ["stock_holds"],
  },
);

/** A status alone cannot tell us who needs the stock, how much or until when. */
export default ((context) => {
  const migration = addHolds(context);
  return {
    ...migration,
    up: async () => {
      const unresolved = await queryOnePrimary<{ id: number }>(sql`
        SELECT stockItem.id FROM stock_items AS stockItem
        WHERE stockItem.status = 'reserved' AND NOT EXISTS (
          SELECT 1 FROM stock_allocations AS stockAllocation
          WHERE stockAllocation.stock_item_id = stockItem.id
            AND stockAllocation.status IN ('reserved', 'checked_out')
        ) ORDER BY stockItem.id LIMIT 1`);
      if (unresolved !== null) {
        throw new Error(
          `Resolve the manual reservation for stock item ${unresolved.id} in the previous version before the upgrade.`,
        );
      }
      await migration.up();
    },
  };
}) satisfies MigrationBuilder;

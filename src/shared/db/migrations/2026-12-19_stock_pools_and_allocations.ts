/** The migration that adds stock pools, pool listing links, and booking stock allocations. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-19_stock_pools_and_allocations",
  "Add stock pools, pool-to-listing links, stock_items.pool_id, and date-aware stock_allocations.",
  {
    columns: { stock_items: ["pool_id"] },
    indexes: [
      "idx_stock_pools_name",
      "idx_stock_items_pool",
      "idx_stock_pool_listings_pair",
      "idx_stock_pool_listings_listing",
      "idx_stock_allocations_item",
      "idx_stock_allocations_booking",
      "idx_stock_allocations_active",
      "idx_stock_allocations_idempotency",
    ],
    newTables: ["stock_pools", "stock_pool_listings", "stock_allocations"],
  },
);

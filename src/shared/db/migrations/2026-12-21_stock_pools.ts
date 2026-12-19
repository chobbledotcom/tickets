import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-21_stock_pools",
  "Add stock pools and optional membership.",
  {
    columns: { stock_items: ["pool_id"] },
    indexes: ["idx_stock_pools_name", "idx_stock_items_pool"],
    newTables: ["stock_pools"],
  },
);

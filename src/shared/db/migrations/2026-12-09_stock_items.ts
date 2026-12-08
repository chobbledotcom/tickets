/** The migration that adds the stock items table. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-09_stock_items",
  "Add stock items. An operator records each thing that the warehouse holds, the location that holds it, and the listing that it is for. A row keeps its SKU as sealed text and as a blind index, so no two items share a SKU.",
  {
    indexes: [
      "idx_stock_items_listing",
      "idx_stock_items_location",
      "idx_stock_items_sku",
    ],
    newTables: ["stock_items"],
  },
);

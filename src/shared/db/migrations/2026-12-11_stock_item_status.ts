/** The migration that adds the status of a stock item and its history. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-11_stock_item_status",
  "Add the status of a stock item and its history. An operator records that an item is checked out, damaged, missing, under maintenance, or retired. Each change of status adds one row to the history of the item.",
  {
    columns: { stock_items: ["status"] },
    indexes: ["idx_stock_movements_item"],
    newTables: ["stock_movements"],
  },
);

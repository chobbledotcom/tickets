/** The migration that adds the two locations of a move to the history of a
 *  stock item. */

import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-12-12_stock_movement_locations",
  "Record each move of a stock item. The history of an item now shows the location that the item left and the location that it went to.",
  // SQLite cannot change a CHECK rule in place. The rebuild adds the two
  // location columns and the rule that accepts a move row.
  ({ recreateTable }) => recreateTable("stock_movements"),
);

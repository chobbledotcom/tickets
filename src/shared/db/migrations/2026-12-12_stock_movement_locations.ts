/** The migration that adds the two locations of a move to the history of a
 *  stock item. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-12_stock_movement_locations",
  "Record each move of a stock item. The history of an item now shows the location that the item left and the location that it went to.",
  { columns: { stock_movements: ["from_location_id", "to_location_id"] } },
);

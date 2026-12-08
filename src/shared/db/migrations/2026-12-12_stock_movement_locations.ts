/** The migration that adds the two locations of a move to the history of a
 *  stock item. */

import type { MigrationBuilder } from "./types.ts";

const migration: MigrationBuilder = ({ additive, recreateTable }) =>
  additive({
    description:
      "Record each move of a stock item. The history of an item now shows the location that the item left and the location that it went to.",
    id: "2026-12-12_stock_movement_locations",
    requires: {
      columns: { stock_movements: ["from_location_id", "to_location_id"] },
      indexes: ["idx_stock_movements_item"],
    },
    // SQLite cannot widen the kind CHECK in place, so rebuild stock_movements
    // from SCHEMA to add the two location columns and accept move rows.
    up: () => recreateTable("stock_movements"),
  });

export default migration;

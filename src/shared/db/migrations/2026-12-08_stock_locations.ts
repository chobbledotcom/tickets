/** The migration that adds the stock locations table. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-08_stock_locations",
  "Add stock locations. An operator names the places that hold stock, such as a site, a shelf, or a bin, and puts one inside another. A row keeps its path as sealed text and as a blind index, so no two locations share a path.",
  {
    indexes: ["idx_stock_locations_parent", "idx_stock_locations_path"],
    newTables: ["stock_locations"],
  },
);

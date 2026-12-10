/** The migration that adds many-to-many stock item to listing links. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-14_stock_item_listings",
  "Add stock item listing links. One stock item can fulfill many listings with a per-listing quantity required, and one listing can draw from many stock items.",
  {
    indexes: [
      "idx_stock_item_listings_pair",
      "idx_stock_item_listings_listing",
    ],
    newTables: ["stock_item_listings"],
  },
);

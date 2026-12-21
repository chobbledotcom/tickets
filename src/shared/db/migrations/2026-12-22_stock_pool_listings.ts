import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-22_stock_pool_listings",
  "Link stock pools to listings with a quantity per booking.",
  {
    indexes: [
      "idx_stock_pool_listings_pair",
      "idx_stock_pool_listings_listing",
    ],
    newTables: ["stock_pool_listings"],
  },
);

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-07_categories",
  "Add categories and their ordered listing links. A category has a sealed slug, name, and description, a parent, and an order. A listing can sit in several categories.",
  {
    indexes: [
      "idx_categories_slug_index",
      "idx_categories_parent_order",
      "idx_category_listings_pair",
      "idx_category_listings_listing",
      "idx_category_listings_order",
    ],
    newTables: ["categories", "category_listings"],
  },
);

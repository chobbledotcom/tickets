import { schemaMigration } from "./define.ts";

/**
 * Public listing attributes: reusable attribute names and reusable
 * multiple-choice options. `2026-12-07_attribute_option_links` owns the table
 * that links an option to the record that selected it.
 */
export default schemaMigration(
  "2026-07-09_listing_attributes",
  "Add listing attributes with reusable multiple-choice options.",
  {
    indexes: ["idx_attributes_sort_order", "idx_attribute_options_attribute"],
    newTables: ["attributes", "attribute_options"],
  },
);

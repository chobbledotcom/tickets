import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-13_category_groups",
  "Add ordered group links to categories so groups can belong to categories alongside listings.",
  {
    indexes: [
      "idx_category_groups_pair",
      "idx_category_groups_group",
      "idx_category_groups_order",
    ],
    newTables: ["category_groups"],
  },
);

/** The migration that links reviews to the records they are about. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-11-30_review_uses",
  "Add review_uses, so a review can appear on a product, category, news post, or page. The table holds no encrypted data.",
  {
    indexes: ["idx_review_uses_item", "idx_review_uses_unique"],
    newTables: ["review_uses"],
  },
);

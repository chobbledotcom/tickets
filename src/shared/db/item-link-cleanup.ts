/** The link rows that point at one record, ready to delete with the record. */

import { imageLinks } from "#db/images.ts";
import type { SqlStatement } from "#db/sql.ts";
import { reviewLinks } from "#features/reviews/db.ts";
import {
  type ItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";

/** The deletes of every image and review link that points at one record. */
export const clearItemLinkStatements = (
  kind: ItemLinkType,
  id: number,
): SqlStatement[] => [
  imageLinks.clearForItemStatement(itemLinkTargets.of(kind)(id)),
  reviewLinks.clearForItemStatement(itemLinkTargets.of(kind)(id)),
];

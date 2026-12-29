/** What points at a listing or a group from outside its own tables. */

import { clearItemLinkStatements } from "#db/item-link-cleanup.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  clearExternalLinksStatement,
  externalLinkTargets,
} from "#features/external-sources/target.ts";
import { clearItemEdgesStatement } from "#features/site-pages/items-db.ts";
import { sitePageItemTargets } from "#features/site-pages/target.ts";

/** Remove every site page item, image use, review use and external link that
 * points at one listing or one group. The delete of the record rides in the
 * same batch, so no page keeps a link to a record that is gone. */
export const clearItemReferencesStatements = (
  kind: "group" | "listing",
  id: number,
): SqlStatement[] => [
  clearItemEdgesStatement(sitePageItemTargets.of(kind)(id)),
  ...clearItemLinkStatements(kind, id),
  clearExternalLinksStatement(externalLinkTargets.of(kind)(id)),
];

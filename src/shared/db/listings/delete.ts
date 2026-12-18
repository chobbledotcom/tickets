/** Listing deletion and owned-row cleanup. */

import { SERVICING_KIND } from "#db/attendees/kind.ts";
import { clearAttributeLinksStatement } from "#db/attributes.ts";
import type { TxScope } from "#db/client.ts";
import { clearItemReferencesStatements } from "#db/item-references.ts";
import { noteDeleteStatement } from "#db/notes/queries.ts";
import { executeBatchOn } from "#db/on-tx.ts";
import { equal, or } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { deleteAllocationsForListingStatement } from "#db/stock/allocations/guards.ts";
import { deleteFrom } from "#db/write.ts";

/** Delete one listing and its listing-owned relationships in one batch. The
 *  batch runs on the caller's transaction when it runs inside one, and as its
 *  own batch otherwise. The listing's notes go with it: a note names the
 *  record it is about by entity_type + entity_id, so it cannot ride a plain
 *  listing_id delete. */
export const deleteListing = async (
  listingId: number,
  tx?: TxScope,
): Promise<void> => {
  const ofListing = { listingId };
  const statements: SqlStatement[] = [
    deleteAllocationsForListingStatement(listingId),
    // Move to the earliest surviving dated hold, or keep the deleted hold's date.
    sql`UPDATE attendees AS attendee
           SET service_date = COALESCE(
             (SELECT DATE(MIN(hold.start_at)) FROM listing_attendees AS hold
               WHERE hold.attendee_id = attendee.id
                 AND hold.listing_id != ${listingId}
                 AND hold.quantity > 0),
             (SELECT DATE(MIN(hold.start_at)) FROM listing_attendees AS hold
               WHERE hold.attendee_id = attendee.id
                 AND hold.quantity > 0)
           )
         WHERE attendee.kind = ${SERVICING_KIND}
           AND attendee.id IN (
             SELECT held.attendee_id FROM listing_attendees AS held
              WHERE held.listing_id = ${listingId} AND held.start_at IS NOT NULL
           )`,
    deleteFrom(tables.listing_attendees).where(ofListing),
    deleteFrom(tables.listing_questions).where(ofListing),
    clearAttributeLinksStatement({ id: listingId, kind: "listing" }),
    deleteFrom(tables.listing_parents).where((link) =>
      or(
        equal(link.parentListingId, listingId),
        equal(link.childListingId, listingId),
      ),
    ),
    deleteFrom(tables.category_listings).where(ofListing),
    deleteFrom(tables.group_listings).where(ofListing),
    ...clearItemReferencesStatements("listing", listingId),
    deleteFrom(tables.activity_log).where(ofListing),
    deleteFrom(tables.listing_prices).where(ofListing),
    noteDeleteStatement("listing", sql`${listingId}`),
    deleteFrom(tables.listings).where({ id: listingId }),
  ];
  await executeBatchOn(statements, tx);
};

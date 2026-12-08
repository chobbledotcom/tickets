/** The listings a group's "add listings" form can offer. */

import { getListingChoicesWhere } from "#db/listings/catalog.ts";
import { equal, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { OrderedListing } from "#shared/sort-listings.ts";
import type { LinkableItem } from "#types";

/** A candidate listing for the form: enough to sort it, name it, show
 *  whether it is active. The form shows nothing else, so this read skips the
 *  whole listing record — no money, day-price or image subqueries, and no
 *  encrypted columns beyond the name. Its availability values are the
 *  effective ones, so it sorts the same way a full listing record does. */
export type GroupListingCandidate = OrderedListing &
  Pick<LinkableItem, "active">;

/**
 * Listings that are NOT already in the given group. Membership is many-to-many,
 * so a listing already in another group is still a valid candidate here; only
 * this group's current members are excluded.
 */
export const getListingsNotInGroup = (
  groupId: number,
): Promise<GroupListingCandidate[]> => {
  const memberIds = from(tables.group_listings)
    .where((member) => equal(member.groupId, groupId))
    .values((member) => member.listingId);
  return getListingChoicesWhere((listing) => notInQuery(listing.id, memberIds));
};

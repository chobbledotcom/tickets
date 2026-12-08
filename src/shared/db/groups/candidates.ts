/** The listings a group's "add listings" form can offer. */

import { getListingChoicesWhere } from "#db/listings/catalog.ts";
import { equal, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { OrderedListing } from "#shared/sort-listings.ts";
import type { LinkableItem } from "#types";

/** A candidate listing for the form: enough to sort it, name it, and show
 *  whether it is active. The form needs nothing else, so this read skips
 *  money, day-price, and image subqueries, plus encrypted columns beyond the
 *  name. Its availability fields hold the resolved values, so it sorts like a
 *  full listing record. */
export type GroupListingCandidate = OrderedListing &
  Pick<LinkableItem, "active">;

/**
 * Listings that are NOT already in the given group. Membership is many-to-many,
 * so a listing already in another group is still a valid candidate here. Only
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

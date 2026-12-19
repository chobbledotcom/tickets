/** The group overview and its member choices. */

import { customerBookingLines } from "#db/attendees/booking-lines.ts";
import { pageRows, readPage } from "#db/fill-together.ts";
import { groupListingsPart } from "#db/groups.ts";
import { activeHolidaysPart } from "#db/holidays.ts";
import { listingChoicesPart } from "#db/listings/catalog.ts";
import { equal, inQuery, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { OrderedListing } from "#shared/catalog-order.ts";
import type { LinkableItem } from "#types";

/** A candidate listing for the form: enough to sort it, name it, and show
 *  whether it is active. The form needs nothing else, so this read skips
 *  money, day-price, and image subqueries, plus encrypted columns beyond the
 *  name. Its availability fields hold the resolved values, so it sorts like a
 *  full listing record. */
export type GroupListingCandidate = OrderedListing &
  Pick<LinkableItem, "active">;

/** The counts and the membership form must describe the same set of listings.
 * Keep zero-quantity lines: their owners still count in the answer summary. */
export const getGroupOverviewRows = async (
  groupId: number,
  includeChoices = true,
) => {
  const memberIds = from(tables.group_listings)
    .where((member) => equal(member.groupId, groupId))
    .values((member) => member.listingId);
  const lines = customerBookingLines()
    .where((line) => [inQuery(line.listingId, memberIds)])
    .select((line) => ({
      checked_in: line.checkedIn,
      id: line.attendeeId,
      quantity: line.quantity,
    }));
  const summary = {
    attendees: pageRows(lines),
    listings: groupListingsPart(groupId),
  };
  if (!includeChoices) {
    return { ...(await readPage(summary)), candidates: [], holidays: [] };
  }
  return readPage({
    ...summary,
    candidates: listingChoicesPart((listing) =>
      notInQuery(listing.id, memberIds),
    ),
    holidays: activeHolidaysPart(),
  });
};

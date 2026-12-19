/** The group overview and its member choices. */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { pageRows } from "#db/fill-together.ts";
import { groupListingsPart } from "#db/groups.ts";
import { activeHolidaysPart, type Holiday } from "#db/holidays.ts";
import { listingChoicesPart } from "#db/listings/catalog.ts";
import { groupQuestionsPart } from "#db/questions/queries.ts";
import { equal, inQuery, literal, notInQuery } from "#db/select/expression.ts";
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
export const groupOverviewParts = (
  groupId: number,
  includeChoices: boolean,
) => {
  const memberIds = from(tables.group_listings)
    .where((member) => equal(member.groupId, groupId))
    .values((member) => member.listingId);
  const bookings = from(tables.listing_attendees, { attendee: {} }).where(
    (line) => [
      equal(line.attendee.kind, literal(ATTENDEE_KIND)),
      inQuery(line.listingId, memberIds),
    ],
  );
  const lines = bookings.select((line) => ({
    checked_in: line.checkedIn,
    id: line.attendeeId,
    quantity: line.quantity,
  }));
  return {
    attendees: pageRows(lines),
    candidates: includeChoices
      ? listingChoicesPart((listing) => notInQuery(listing.id, memberIds))
      : pageRows<GroupListingCandidate>(null),
    holidays: includeChoices ? activeHolidaysPart() : pageRows<Holiday>(null),
    listings: groupListingsPart(groupId),
    questions: groupQuestionsPart(memberIds, bookings.exists()),
  };
};

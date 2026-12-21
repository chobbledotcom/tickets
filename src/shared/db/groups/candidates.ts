/** The group overview and customer roster. */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { attendeeBatchStatement } from "#db/attendees/select.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  pageRows,
} from "#db/fill-together.ts";
import { groupListingsPart, groupPackagePriceRows } from "#db/groups.ts";
import { activeHolidaysPart, type Holiday } from "#db/holidays.ts";
import { groupDayPricesPart } from "#db/listing-prices.ts";
import { listingChoicesPart } from "#db/listings/catalog.ts";
import { groupQuestionsPart } from "#db/questions/queries.ts";
import { equal, inQuery, literal, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { OrderedListing } from "#shared/catalog-order.ts";
import {
  type Group,
  type GroupListing,
  isPaidListing,
  type LinkableItem,
  type ListingWithCount,
} from "#types";

export const groupPriceParts = (id: number, prices = pageRows) => ({
  dayPrices: groupDayPricesPart(id),
  rows: prices(groupPackagePriceRows([id])),
});

export type GroupPricing = {
  hasPaidListing: boolean;
  members?: GroupListing[];
};

const hasPaidDay = (prices: Map<number, Map<number, number>>) => {
  for (const byDay of prices.values()) {
    for (const price of byDay.values()) {
      if (price > 0) return true;
    }
  }
  return false;
};

/** A free member can have a positive package price. Keep the member rows
 * for the capacity check on the overview. */
export const groupPricingPart = (
  group: Group,
  listings: ListingWithCount[],
): PagePart<GroupPricing> => {
  const hasPaidListing = listings.some(isPaidListing);
  if (hasPaidListing || !group.isPackage || listings.length === 0) {
    return knownPart({ hasPaidListing });
  }
  return combinePageParts(groupPriceParts(group.id), ({ dayPrices, rows }) => {
    const paid = rows.some((row) => (row.packagePrice ?? 0) > 0);
    return { hasPaidListing: paid || hasPaidDay(dayPrices), members: rows };
  });
};

/** A candidate listing for the form: enough to sort it, name it, and show
 *  whether it is active. The form needs nothing else, so this read skips
 *  money, day-price, and image subqueries, plus encrypted columns beyond the
 *  name. Its availability fields hold the resolved values, so it sorts like a
 *  full listing record. */
export type GroupListingCandidate = OrderedListing &
  Pick<LinkableItem, "active">;

/** Include inactive members and customers with zero tickets on both tabs. */
const groupScope = (groupId: number) => {
  const memberIds = from(tables.group_listings)
    .where((member) => equal(member.groupId, groupId))
    .values((member) => member.listingId);
  const bookings = from(tables.listing_attendees, { attendee: {} }).where(
    (line) => [
      equal(line.attendee.kind, literal(ATTENDEE_KIND)),
      inQuery(line.listingId, memberIds),
    ],
  );
  return {
    bookings,
    memberIds,
    parts: {
      listings: groupListingsPart(groupId),
      questions: groupQuestionsPart(memberIds, bookings.exists()),
    },
  };
};

/** Keep the package and parent of each line for its answers. The roster
 * needs refund status but neither the price paid nor the balance. */
export const groupRosterParts = (groupId: number) => {
  const { memberIds, parts } = groupScope(groupId);
  const lines = attendeeBatchStatement({
    fields: ["refunded", "package_group_id", "parent_listing_id"],
    order: "created_desc",
    owedScope: "booking",
    where: { listingIdsSubquery: memberIds },
  });
  return { ...parts, raw: pageRows(lines) };
};

export const groupOverviewParts = (
  groupId: number,
  includeChoices: boolean,
) => {
  const { bookings, memberIds, parts } = groupScope(groupId);
  const lines = bookings.select((line) => ({
    checked_in: line.checkedIn,
    id: line.attendeeId,
    quantity: line.quantity,
  }));
  return {
    ...parts,
    attendees: pageRows(lines),
    candidates: includeChoices
      ? listingChoicesPart((listing) => notInQuery(listing.id, memberIds))
      : pageRows<GroupListingCandidate>(null),
    holidays: includeChoices ? activeHolidaysPart() : pageRows<Holiday>(null),
  };
};

/** The group overview and customer roster. */

import { attendeeBatchStatement } from "#db/attendees/select.ts";
import { customerBookings } from "#db/attendees/ticket-lines.ts";
import { knownPart, pageRows } from "#db/fill-together.ts";
import { groupListingIdsQuery } from "#db/groups/table.ts";
import { groupListingsPart, groupPackagePriceRows } from "#db/groups.ts";
import { groupDayPricesPart } from "#db/listing-prices.ts";
import { listingChoicesPart } from "#db/listings/catalog.ts";
import {
  BOOKING_ANSWER_LEVELS,
  LINE_ANSWER_LEVELS,
} from "#db/question-types.ts";
import { changedAnswersPart } from "#db/questions/attendee-answers/at-booking.ts";
import {
  choiceAnswersForIdsPart,
  lineAnswersPart,
  textAnswersPart,
} from "#db/questions/attendee-answers/reads.ts";
import {
  groupQuestionsPart,
  listingFreeTextQuestionIds,
  listingQuestionAnswerIds,
} from "#db/questions/queries.ts";
import {
  inQuery,
  notInQuery,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { sql, typedSql } from "#db/sql.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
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

const listingPricing = (
  group: Group,
  listings: ListingWithCount[],
): GroupPricing | null => {
  const hasPaidListing = listings.some(isPaidListing);
  return hasPaidListing || !group.isPackage || listings.length === 0
    ? { hasPaidListing }
    : null;
};

/** A free member can have a positive package price. Keep the member rows
 *  for the capacity check on the overview. */
export const groupPricingFrom = (
  group: Group,
  listings: ListingWithCount[],
  dayPrices: Map<number, Map<number, number>>,
  rows: GroupListing[],
): GroupPricing => {
  const priced = listingPricing(group, listings);
  if (priced !== null) return priced;
  const paid = rows.some((row) => (row.packagePrice ?? 0) > 0);
  return { hasPaidListing: paid || hasPaidDay(dayPrices), members: rows };
};

/** Read package prices only for a package group, in the page batch. */
export const groupPricingReadParts = (group: Group) =>
  group.isPackage
    ? groupPriceParts(group.id)
    : {
        dayPrices: knownPart(new Map<number, Map<number, number>>()),
        rows: knownPart<GroupListing[]>([]),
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
  const memberIds = groupListingIdsQuery(groupId);
  const bookings = customerBookings().where((line) =>
    inQuery(line.listingId, memberIds),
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

export const groupListingAccountIds = (groupId: number) =>
  typedSql<ValuesStatement<string>>(
    sql`SELECT CAST(listing_id AS TEXT)
          FROM (${groupListingIdsQuery(groupId)})`,
  );

export const groupChoiceAnswersPart = (groupId: number) => {
  const { bookings, memberIds } = groupScope(groupId);
  return choiceAnswersForIdsPart(
    bookings.values((line) => line.attendeeId),
    listingQuestionAnswerIds(memberIds),
  );
};

/** Every answer read a group roster needs, in its first page batch. */
export const groupAnswerDataParts = (groupId: number, key: CryptoKey) => {
  const { bookings, memberIds } = groupScope(groupId);
  const attendeeIds = bookings.values((line) => line.attendeeId);
  return {
    attendeeAnswerMap: choiceAnswersForIdsPart(
      attendeeIds,
      listingQuestionAnswerIds(memberIds),
    ),
    changedAttendeeIds: changedAnswersPart(attendeeIds),
    lineAnswerMap: lineAnswersPart(
      attendeeIds,
      memberIds,
      listingFreeTextQuestionIds(memberIds, LINE_ANSWER_LEVELS),
      key,
    ),
    textAnswerMap: textAnswersPart(
      attendeeIds,
      key,
      listingFreeTextQuestionIds(memberIds, BOOKING_ANSWER_LEVELS),
    ),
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

import { groupRunningTotal } from "#db/capacity.ts";
import { combinePageParts, pageRows } from "#db/fill-together.ts";
import {
  type Condition,
  type Counted,
  type Expr,
  equal,
  greaterThan,
  type IdFilter,
  idAmong,
  inQuery,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { mapById } from "#fp";
import { capacityRuleTypeSql } from "#shared/capacity/rules.ts";
import { mapMapValues } from "#shared/fp/records.ts";
import {
  type OwnedIntervalRow,
  perDayLoads,
  type SpanBounds,
  spanLoadsOf,
  spanLoadsOver,
} from "./range.ts";

/** The read of the groups that carry a cap. */
export const cappedGroups = (keep: (group: Node<"groups">) => Condition) =>
  from(tables.groups).where((group) => [
    greaterThan(group.maxAttendees, 0),
    keep(group),
  ]);

/** One capped-group row with its total spent against it. */
export type CappedGroupTotal = {
  id: number;
  maxAttendees: number;
  total: Counted;
};

/** Capped groups with the total spent against them. */
export const cappedGroupTotalsQuery = (
  rows: ReturnType<typeof cappedGroups>,
  total: (group: Node<"groups">) => Expr<Counted>,
) =>
  rows.select((group) => ({
    id: group.id,
    maxAttendees: group.maxAttendees,
    total: total(group),
  }));

/** Capped groups with the total spent against them, or null when empty. */
export const cappedGroupTotals = (
  rows: ReturnType<typeof cappedGroups> | null,
  total: (group: Node<"groups">) => Expr<Counted>,
) => (rows ? cappedGroupTotalsQuery(rows, total) : null);

/** Places left against a capped group, never below zero. */
export const spotsLeft = (row: CappedGroupTotal) =>
  Math.max(0, row.maxAttendees - Number(row.total));

/** Date-less places left for each capped group, keyed by group id. */
export const remainingOf = mapById(spotsLeft);

/** Ids of the listings the caller named, as a read of their own rows. */
export const listedIds = (listingIds: IdFilter) =>
  from(tables.listings)
    .as("listed")
    .where((listing) => idAmong(listing.id, listingIds))
    .values((listing) => listing.id);

export type ListingIdQuery = ReturnType<typeof listedIds>;

/** Group ids that hold one of the listings the `listingQuery` selects. */
export const groupIdsForListingQuery = (listingQuery: ListingIdQuery) =>
  from(tables.group_listings)
    .where((member) => inQuery(member.listingId, listingQuery))
    .values((member) => member.groupId);

/** Group ids that hold one of `listingIds`. */
export const listingGroupIds = (listingIds: IdFilter) =>
  groupIdsForListingQuery(listedIds(listingIds));

const groupDayLines = (cappedIds: ReturnType<typeof cappedGroups>) =>
  from(tables.listing_attendees, { listing: {} })
    .as("attendee")
    .join("membership", tables.group_listings, (line) =>
      equal(line.membership.listingId, line.listingId),
    )
    .where((line) => [
      inQuery(
        line.membership.groupId,
        cappedIds.values((group) => group.id),
      ),
      capacityRuleTypeSql("perDateCap", line.listing.listingType),
    ]);

/** Bookings against the capped groups selected by `cappedIds`, over `span`. */
export const groupDayLoadsOver = (
  cappedIds: ReturnType<typeof cappedGroups>,
  span: SpanBounds,
) =>
  spanLoadsOver(
    groupDayLines(cappedIds),
    span,
    (line) => line.membership.groupId,
  );

/** Bookings against the capped groups selected by `cappedIds`, per day. */
export const groupDayLoads = (
  cappedIds: ReturnType<typeof cappedGroups>,
  days: string[],
) =>
  spanLoadsOf(
    groupDayLines(cappedIds),
    days,
    (line) => line.membership.groupId,
  );

/** Remaining places per day for each capped group from preloaded rows. */
export const groupByDayFromRows = (
  caps: readonly CappedGroupTotal[],
  lines: readonly OwnedIntervalRow[],
  days: string[],
) => {
  const byGroup = Map.groupBy(lines, (row) => row.owner_id);
  return mapById(({ id, maxAttendees, total }: CappedGroupTotal) => {
    const places = maxAttendees - Number(total);
    const loads = perDayLoads(byGroup.get(id) ?? [], days);
    return mapMapValues(loads, (booked) => places - booked);
  })(caps);
};

/** Capped groups with their date-less running total spent against them. */
export const cappedGroupDatelessTotals = (
  caps: ReturnType<typeof cappedGroups>,
) =>
  cappedGroupTotals(caps, (group) =>
    groupRunningTotal(group.id, "dateLessCap"),
  );

/** Fixed total and daily bookings for the capped groups `caps` selects. */
export const cappedGroupDailyParts = (
  caps: ReturnType<typeof cappedGroups>,
  days: string[],
) =>
  combinePageParts(
    {
      caps: pageRows(cappedGroupDatelessTotals(caps)),
      lines: pageRows(groupDayLoads(caps, days)),
    },
    ({ caps, lines }) => groupByDayFromRows(caps, lines, days),
  );

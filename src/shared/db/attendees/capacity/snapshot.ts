/**
 * One capacity reading that answers every span on a page.
 *
 * A shorter stay's days are the prefix of a longer stay. One reading for the
 * widest span answers every narrower span in memory with no extra reads. A
 * page with nine booking lengths costs the same as one length and stays inside
 * the edge subrequest budget.
 */

import { queryAll } from "#db/client.ts";
import { listingGroups } from "#db/groups/table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { requiredMapValue } from "#fp";
import { countsPerDate } from "#shared/capacity-rules.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { clampDurationDays } from "#types";
import {
  getGroupPerDayRemaining,
  getGroupRemainingByGroupId,
} from "./groups.ts";
import { getListingGroupMembership } from "./listing.ts";
import { expandDailyRange, perDayLoads, spanLoadsOf } from "./range.ts";
import type { ListingCapacityRow } from "./types.ts";

/** Booked units per day for each listing, in one query. */
const loadsByListing = async (
  listingIds: number[],
  days: string[],
): Promise<Map<number, Map<string, number>>> => {
  if (listingIds.length === 0) return new Map();
  const rows = await queryAll(
    spanLoadsOf(
      from(tables.listing_attendees)
        .as("attendee")
        .where({ listingId: listingIds }),
      days,
      (line) => line.listingId,
    ),
  );
  const byListing = Map.groupBy(rows, (row) => row.owner_id);
  return new Map(
    listingIds.map((id) => [id, perDayLoads(byListing.get(id) ?? [], days)]),
  );
};

/**
 * Everything a span calculation reads, loaded once for the widest span in play.
 * `days` is empty when no date is chosen. In that date-less reading,
 * day-by-day figures are unused and running totals answer instead.
 */
export type CapacitySnapshot = {
  days: string[];
  membership: ReadonlyMap<number, number[]>;
  bookedByDay: ReadonlyMap<number, ReadonlyMap<string, number>>;
  groupByDay: ReadonlyMap<number, ReadonlyMap<string, number>>;
  datelessGroupRemaining: ReadonlyMap<number, number>;
};

/** Whether this listing is judged day by day in this snapshot. */
export const judgedByDay = (
  listing: ListingCapacityRow,
  snapshot: Pick<CapacitySnapshot, "days">,
): boolean => countsPerDate(listing.listingType) && snapshot.days.length > 0;

/**
 * Read capacity for `listings` once, covering every day the widest booking
 * span reaches from `date`. Pass `knownMembership` when the caller already
 * knows which groups the listings belong to, to save that lookup.
 */
export const loadCapacitySnapshot = async (
  listings: ListingCapacityRow[],
  date: string | null,
  widestSpanDays: number,
  knownMembership?: ReadonlyMap<number, number[]>,
): Promise<CapacitySnapshot> => {
  const days = date
    ? expandDailyRange(
        parseDateStringOrThrow(date, "a capacity snapshot date"),
        widestSpanDays,
      )
    : [];
  const membership =
    knownMembership ?? (await getListingGroupMembership(listings));
  const groupsOf = (listing: ListingCapacityRow): number[] =>
    listingGroups.idsFor(membership, listing.id);
  const byDay = listings.filter((listing) => judgedByDay(listing, { days }));
  const byTotal = listings.filter((listing) => !judgedByDay(listing, { days }));

  const [datelessGroupRemaining, bookedByDay, groupByDay] = await Promise.all([
    getGroupRemainingByGroupId(byTotal.flatMap(groupsOf), null),
    loadsByListing(
      byDay.map((listing) => listing.id),
      days,
    ),
    // Every group, not just day-judged listings' groups: a caller checking
    // remaining capacity for a whole group needs its day-by-day figures too.
    days.length === 0
      ? Promise.resolve(new Map<number, Map<string, number>>())
      : getGroupPerDayRemaining(listings.flatMap(groupsOf), days),
  ]);
  return { bookedByDay, datelessGroupRemaining, days, groupByDay, membership };
};

/** The snapshot's first `span` days. Clamping matches stored bookings, so a
 * zero-day request still reads the start day. */
const daysOfSpan = (
  snapshot: Pick<CapacitySnapshot, "days">,
  span: number,
): string[] => snapshot.days.slice(0, clampDurationDays(span));

/** The lowest of a set of day-by-day figures over the given days. */
const lowestOverDays = (
  byDay: ReadonlyMap<string, number>,
  days: string[],
): number => Math.min(...days.map((day) => requiredMapValue(byDay, day)));

/** Each capped group's lowest remaining over one span prefix — the pool
 *  figures a date-aware caller folds into a parent's combined capacity. A
 *  group the snapshot holds no day-by-day figures for maps to nothing. */
export const groupRemainingForSpan = (
  snapshot: CapacitySnapshot,
  spanDays: number,
): ReadonlyMap<number, number> =>
  new Map(
    [...snapshot.groupByDay].map(([groupId, byDay]) => [
      groupId,
      lowestOverDays(byDay, daysOfSpan(snapshot, spanDays)),
    ]),
  );

/** One listing's booked units per day, from the snapshot's reading. */
const bookedByDayOf = (
  snapshot: CapacitySnapshot,
  listingId: number,
): ReadonlyMap<string, number> =>
  requiredMapValue(snapshot.bookedByDay, listingId);

/** How many units one date-less listing still holds: its running total,
 * lowered by each capped group's remaining. A date-less listing's cap never
 * changes with the date, so no span is involved. */
const datelessRemainingOf = (
  listing: ListingCapacityRow,
  snapshot: CapacitySnapshot,
): number => {
  const groupCaps = listingGroups
    .idsFor(snapshot.membership, listing.id)
    .map((groupId) => snapshot.datelessGroupRemaining.get(groupId))
    .filter((remaining): remaining is number => remaining !== undefined);
  return Math.min(listing.maxAttendees - listing.attendeeCount, ...groupCaps);
};

/** Remaining units for each listing, each judged over its own booking span.
 * `spanOf` returns how many days that listing occupies. A listing not judged
 * day by day reads its running total instead.
 */
export const remainingFromSnapshot = <Listing extends ListingCapacityRow>(
  snapshot: CapacitySnapshot,
  listings: Listing[],
  spanOf: (listing: Listing) => number,
): Map<number, number> => {
  const groupsOf = (listing: Listing): number[] =>
    listingGroups.idsFor(snapshot.membership, listing.id);
  return new Map(
    listings.map((listing: Listing): [number, number] => {
      const capsOf = (
        source: ReadonlyMap<number, ReadonlyMap<string, number>>,
        days: string[],
      ): number[] =>
        groupsOf(listing)
          .map((groupId) => source.get(groupId))
          .filter((byDay): byDay is ReadonlyMap<string, number> => !!byDay)
          .map((byDay) => lowestOverDays(byDay, days));
      if (!judgedByDay(listing, snapshot)) {
        return [listing.id, datelessRemainingOf(listing, snapshot)];
      }
      const days = daysOfSpan(snapshot, spanOf(listing));
      const booked = bookedByDayOf(snapshot, listing.id);
      const ownRemaining = Math.min(
        ...days.map(
          (day) => listing.maxAttendees - requiredMapValue(booked, day),
        ),
      );
      return [
        listing.id,
        Math.min(ownRemaining, ...capsOf(snapshot.groupByDay, days)),
      ];
    }),
  );
};

/** How many units each date-less listing still holds: the date-less reading
 * of {@link remainingFromSnapshot}. No span is asked for, because a
 * date-less listing's cap never changes with the date. */
export const datelessRemainingFromSnapshot = (
  listings: readonly ListingCapacityRow[],
  snapshot: CapacitySnapshot,
): Map<number, number> => {
  const remaining = new Map<number, number>();
  for (const listing of listings) {
    remaining.set(listing.id, datelessRemainingOf(listing, snapshot));
  }
  return remaining;
};

/** Each day-judged listing's remaining on every day of the snapshot's span:
 * the pool figures a dated caller judges demand over. Listings judged
 * datelessly are absent. Their running totals answer instead. */
export const perDayRemainingFromSnapshot = (
  snapshot: CapacitySnapshot,
  listings: readonly ListingCapacityRow[],
): Map<number, Map<string, number>> =>
  new Map(
    listings
      .filter((listing) => judgedByDay(listing, snapshot))
      .map((listing) => {
        const booked = bookedByDayOf(snapshot, listing.id);
        return [
          listing.id,
          new Map(
            snapshot.days.map((day) => [
              day,
              listing.maxAttendees - requiredMapValue(booked, day),
            ]),
          ),
        ];
      }),
  );

/**
 * One capacity reading that answers every span on a page.
 *
 * A shorter stay's days are the prefix of a longer stay. One reading for the
 * widest span answers every narrower span in memory with no extra reads. A
 * page with nine booking lengths costs the same as one length and stays inside
 * the edge subrequest budget.
 */

import {
  combinePageParts,
  knownPart,
  type PagePart,
  pageRows,
  projectPageRows,
  readPart,
} from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import {
  inQuery,
  literal,
  type ValuesStatement,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { mapById, mapNotNullish, partition, requiredMapValue } from "#fp";
import { countsPerDate } from "#shared/capacity/rules.ts";
import { foldGroupedForKeys, mapMapValues } from "#shared/fp/records.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { clampDurationDays, MAX_DURATION_DAYS } from "#types";
import {
  type CappedGroupTotal,
  cappedGroupDatelessTotals,
  cappedGroups,
  groupByDayFromRows,
  groupDayLoadsOver,
  groupIdsForListingQuery,
} from "./capped-groups.ts";
import {
  datelessGroupRemainingForListingsPart,
  groupPerDayForListingsPart,
  relatedListings,
} from "./groups.ts";
import { dailyCountsPart, getListingGroupMembership } from "./listing.ts";
import {
  expandDailyRange,
  type OwnedIntervalRow,
  perDayLoads,
  type SpanBounds,
  spanLoadsOf,
  spanLoadsOver,
} from "./range.ts";
import type { ListingCapacityRow } from "./types.ts";

const bookedByDayFromRows = (
  listingIds: number[],
  rows: readonly OwnedIntervalRow[],
  days: string[],
) =>
  foldGroupedForKeys(
    listingIds,
    (row: OwnedIntervalRow) => row.owner_id,
    (listingRows) => perDayLoads(listingRows, days),
  )(rows);

/** Booked units per day for each listing, in one query. */
const listingLoadsPart = (ids: number[], days: string[]) =>
  dailyCountsPart(ids, (listingIds) => {
    const statement = spanLoadsOf(
      from(tables.listing_attendees)
        .as("attendee")
        .where({ listingId: listingIds }),
      days,
      (line) => line.listingId,
    );
    return projectPageRows(statement, (rows) =>
      bookedByDayFromRows(listingIds, rows, days),
    );
  });

/** Preloaded dated capacity rows covering listings and direct link neighbours. */
export type LinkedDateCapacityRows = {
  groupCaps: CappedGroupTotal[];
  groupLines: OwnedIntervalRow[];
  listingLines: OwnedIntervalRow[];
};

const snapshotDays = (date: string, widestSpanDays: number) =>
  expandDailyRange(
    parseDateStringOrThrow(date, "a capacity snapshot date"),
    widestSpanDays,
  );

const dateSpanForListings = (
  date: string,
  related: ReturnType<typeof relatedListings>,
): SpanBounds => {
  const widestDays = from(tables.listings)
    .as("spanListing")
    .where((listing) => inQuery(listing.id, related))
    .scalar((listing) =>
      valued<number>(
        sql`COALESCE(MIN(MAX(${listing.durationDays}), ${literal(MAX_DURATION_DAYS)}), 1)`,
      ),
    );
  return {
    endAt: valued<string>(
      sql`date(${date}, '+' || ${widestDays} || ' days') || 'T00:00:00.000Z'`,
    ),
    startAt: `${date}T00:00:00Z`,
  };
};

/** Dated capacity rows for `listingIds` and their direct parent/child neighbours,
 *  so a catalog batch can build its snapshot without a second round trip. */
export const linkedDateCapacityRowsPart = (
  listingIds: ValuesStatement<number>,
  date: string,
): PagePart<LinkedDateCapacityRows> => {
  const related = relatedListings(listingIds);
  const span = dateSpanForListings(date, related);
  const caps = cappedGroups((group) =>
    inQuery(group.id, groupIdsForListingQuery(related)),
  );
  return combinePageParts(
    {
      groupCaps: pageRows<CappedGroupTotal>(cappedGroupDatelessTotals(caps)),
      groupLines: pageRows<OwnedIntervalRow>(groupDayLoadsOver(caps, span)),
      listingLines: pageRows<OwnedIntervalRow>(
        spanLoadsOver(
          from(tables.listing_attendees)
            .as("attendee")
            .where((line) => inQuery(line.listingId, related)),
          span,
          (line) => line.listingId,
        ),
      ),
    },
    (rows) => rows,
  );
};

/** Build a capacity snapshot from preloaded dated capacity rows. */
export const snapshotFromDateRows = (
  rows: LinkedDateCapacityRows,
  listings: readonly ListingCapacityRow[],
  date: string,
  widestSpanDays: number,
  membership: CapacitySnapshot["membership"],
  datelessGroupRemaining: CapacitySnapshot["datelessGroupRemaining"],
): CapacitySnapshot => {
  const days = snapshotDays(date, widestSpanDays);
  return {
    bookedByDay: bookedByDayFromRows(
      listings.map((listing) => listing.id),
      rows.listingLines,
      days,
    ),
    datelessGroupRemaining,
    days,
    groupByDay: groupByDayFromRows(rows.groupCaps, rows.groupLines, days),
    membership,
  };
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

/** A total must come from the same request as the group memberships. */
type KnownGroups = {
  groupIdsByListingId?: CapacitySnapshot["membership"];
  groupRemainingByGroupId?: CapacitySnapshot["datelessGroupRemaining"];
};

/** One read covers the widest span. Reuse any group facts the page has. */
export const capacitySnapshotPart = (
  listings: ListingCapacityRow[],
  date: string | null,
  widestSpanDays: number,
  known: KnownGroups,
): PagePart<CapacitySnapshot> => {
  const days = date ? snapshotDays(date, widestSpanDays) : [];
  const [byDay, byTotal] = partition((listing: ListingCapacityRow) =>
    judgedByDay(listing, { days }),
  )(listings);
  const bookedByDay = listingLoadsPart(
    byDay.map((listing) => listing.id),
    days,
  );
  const groups = groupLimits(listings, byTotal, days, known);
  return combinePageParts({ bookedByDay, ...groups }, (values) => ({
    ...values,
    days,
  }));
};

/** The snapshot's group parts. The group reads derive their group ids from
 * the listing ids with a `group_listings` subquery, so the caller needs no
 * membership read of its own. */
export const groupLimits = (
  listings: ListingCapacityRow[],
  byTotal: ListingCapacityRow[],
  days: string[],
  known: KnownGroups,
) => ({
  datelessGroupRemaining: known?.groupRemainingByGroupId
    ? knownPart(known.groupRemainingByGroupId)
    : datelessGroupRemainingForListingsPart(
        byTotal.map((listing) => listing.id),
      ),
  // Fixed members also need the daily totals of their groups.
  groupByDay: groupPerDayForListingsPart(
    days.length ? listings.map((listing) => listing.id) : [],
    days,
  ),
  membership: known.groupIdsByListingId
    ? knownPart(known.groupIdsByListingId)
    : listingGroups.idsByKeyPart(listings.map((listing) => listing.id)),
});

export const loadCapacitySnapshot = async (
  listings: ListingCapacityRow[],
  date: string | null,
  widestSpanDays: number,
  known?: KnownGroups,
) =>
  readPart(
    capacitySnapshotPart(
      listings,
      date,
      widestSpanDays,
      known ?? {
        groupIdsByListingId: await getListingGroupMembership(listings),
      },
    ),
  );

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
  mapMapValues(snapshot.groupByDay, (byDay) =>
    lowestOverDays(byDay, daysOfSpan(snapshot, spanDays)),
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
  const groupCaps = mapNotNullish((groupId: number) =>
    snapshot.datelessGroupRemaining.get(groupId),
  )(listingGroups.idsFor(snapshot.membership, listing.id));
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
        mapNotNullish((groupId: number) => {
          const byDay = source.get(groupId);
          return byDay ? lowestOverDays(byDay, days) : undefined;
        })(groupsOf(listing));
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
): Map<number, number> =>
  mapById((listing: ListingCapacityRow) =>
    datelessRemainingOf(listing, snapshot),
  )(listings);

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

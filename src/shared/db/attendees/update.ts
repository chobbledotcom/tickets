/**
 * Update operations for attendees and their per-listing bookings.
 */

import { runningReduce } from "@std/collections/running-reduce";
import { zip } from "@std/collections/zip";
import {
  type StoredTicketLine,
  spreadTicketMoves,
  type TicketDirection,
  type TicketMove,
  type TicketMoveAnswer,
} from "#booking/ticket-moves.ts";
import type { AttendeePii } from "#db/attendee-types.ts";
import { attendeePiiWriteStatements } from "#db/attendees/pii-write.ts";
import { ticketLinesQuery } from "#db/attendees/ticket-lines.ts";
import {
  execute,
  queryAll,
  requireOne,
  resultRows,
  type TxScope,
  useTransaction,
} from "#db/client.ts";
import { executeBatchOn, executeOn } from "#db/on-tx.ts";
import { records } from "#db/record-table.ts";
import { equal, notEqual, plus, valued } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import {
  filter,
  map,
  pipe,
  requiredMapValue,
  sumByKey,
  sumOf,
  unique,
} from "#fp";
import { countsPerDate } from "#shared/capacity-rules.ts";
import { mapMapValues } from "#shared/fp-records.ts";
import { clampDurationDays, type ListingType } from "#types";

/**
 * Move tickets for each (person, listing) and answer what really moved. The
 * lines are read inside the write transaction, so two doors that move
 * tickets at the same time cannot pass a line's bounds. A no-quantity
 * (quantity 0) line and a refunded line are not tickets and never move.
 */
export const moveTickets = (
  direction: TicketDirection,
  moves: readonly TicketMove[],
  transaction?: TxScope,
): Promise<TicketMoveAnswer[]> =>
  useTransaction(transaction, async (tx) => {
    const lines = resultRows<StoredTicketLine>(
      await tx.execute(ticketLinesQuery(moves)),
    );
    const { changed, moved } = spreadTicketMoves(direction, lines, moves);
    if (changed.length > 0) {
      await tx.batch(
        changed.map((line) =>
          update(tables.listing_attendees, {
            checkedIn: line.checked_in,
          }).where({ id: line.id }),
        ),
      );
    }
    return moved;
  });

export const incrementAttachmentDownloads = async (
  attendeeId: number,
  listingId: number,
): Promise<void> => {
  await execute(
    update(tables.listing_attendees, (line) => ({
      attachmentDownloads: plus(line.attachmentDownloads, 1),
    })).where({ attendeeId, listingId: listingId }),
  );
};

export const updateAttendeePII = async (
  attendeeId: number,
  input: AttendeePii,
  transaction?: TxScope,
): Promise<void> => {
  const statements = await attendeePiiWriteStatements(attendeeId, input);
  // Without a caller transaction the batch is its own atomic write. Opening
  // an interactive transaction around it only adds round trips.
  await executeBatchOn(statements, transaction);
};

/**
 * Recompute `end_at` on all existing `listing_attendees` rows for an listing
 * based on a new `duration_days` value. Leaves NULL-start rows alone.
 * The `.000Z` suffix matches the format fresh inserts produce via
 * toISOString() so raw-row dumps stay consistent.
 */
export const recomputeListingBookingRanges = async (
  listingId: number,
  durationDays: number,
  tx?: TxScope,
): Promise<void> => {
  const duration = clampDurationDays(durationDays);
  const statement = update(tables.listing_attendees, (line) => ({
    endAt: valued<string>(
      sql`REPLACE(datetime(${line.startAt}, '+' || ${duration} || ' days'), ' ', 'T') || '.000Z'`,
    ),
  })).where((line) => [
    equal(line.listingId, listingId),
    notEqual(line.startAt, null),
  ]);
  await executeOn(statement, tx);
};

/** A booking's day range as [start, end) YYYY-MM-DD strings (day-aligned —
 * every writer stores midnight-anchored ranges). */
type DayInterval = { start: string; end: string; quantity: number };

type GroupBookingRow = {
  listing_id: number;
  listing_type: ListingType;
  start_at: string | null;
  end_at: string | null;
  quantity: number;
};

type GroupBookingRangeRow = GroupBookingRow & {
  start_at: string;
  end_at: string;
};

const isDailyWithRange = (row: GroupBookingRow): row is GroupBookingRangeRow =>
  countsPerDate(row.listing_type) &&
  row.start_at !== null &&
  row.end_at !== null;

const toDayInterval = (row: GroupBookingRangeRow): DayInterval => ({
  end: row.end_at.slice(0, 10),
  quantity: row.quantity,
  start: row.start_at.slice(0, 10),
});

const maxString = (left: string, right: string): string =>
  left > right ? left : right;

/** Daily occupancy after each start/end boundary. */
const loadsAtBoundaries = (intervals: DayInterval[]): Map<string, number> => {
  const deltas = sumByKey(
    (change: { day: string; delta: number }) => change.day,
    (change) => change.delta,
  )(
    intervals.flatMap(({ start, end, quantity }) => [
      { day: start, delta: quantity },
      { day: end, delta: -quantity },
    ]),
  );
  const days = [...deltas.keys()].toSorted();
  const running = runningReduce(
    days,
    (total, day) => total + requiredMapValue(deltas, day),
    0,
  );
  return new Map(zip(days, running));
};

/** Earliest over-capacity boundary covered by one of the changed listing's
 * ranges, or null when every covered day fits. */
const firstOverCapacityDay = (
  intervals: DayInterval[],
  listingRanges: DayInterval[],
  base: number,
  groupLimit: number,
): string | null => {
  const loads = loadsAtBoundaries(intervals);
  const maxEndByStart = mapMapValues(
    Map.groupBy(listingRanges, (range) => range.start),
    (ranges) => ranges.reduce((best, range) => maxString(best, range.end), ""),
  );
  const startDays = unique(
    map((interval: DayInterval) => interval.start)(intervals),
  ).toSorted();
  const maxEnds = runningReduce(
    startDays,
    (maxEnd, day) => maxString(maxEnd, maxEndByStart.get(day) ?? ""),
    "",
  );
  const overflow = zip(startDays, maxEnds).find(
    ([day, maxEnd]) =>
      day < maxEnd && base + requiredMapValue(loads, day) > groupLimit,
  );
  return overflow ? overflow[0] : null;
};

/** Pure group-cap sweep over already-loaded booking rows. */
const groupCapOverflowDay = (
  rows: GroupBookingRow[],
  listingId: number,
  groupLimit: number,
): string | null => {
  // Non-daily rows count on every day. Daily rows count only over their stored
  // [start, end) range. Legacy daily rows without a full range never count.
  const base = pipe(
    filter((row: GroupBookingRow) => !countsPerDate(row.listing_type)),
    sumOf((row) => row.quantity),
  )(rows);
  const dailyRows = rows.filter(isDailyWithRange);
  const intervals = dailyRows.map(toDayInterval);
  const listingRanges = dailyRows
    .filter((row) => row.listing_id === listingId)
    .map(toDayInterval);
  return firstOverCapacityDay(intervals, listingRanges, base, groupLimit);
};

/**
 * After a duration change on a grouped listing, check whether any day in any
 * existing booking's new range now exceeds the group cap. Returns the
 * earliest over-capacity day, or null if everything fits.
 * Call AFTER recomputeListingBookingRanges so end_at is already updated.
 *
 * One query fetches every booking row in the group. Per-day occupancy is
 * computed in JS with a boundary sweep. Occupancy changes only on days where a
 * booking starts. Checking start days inside this listing's booked ranges
 * finds the earliest overflow without walking every day.
 */
export const checkGroupCapAfterDurationChange = async (
  listingId: number,
  groupId: number,
): Promise<string | null> => {
  const { maxAttendees: groupLimit } = await requireOne(
    records.groups.byId(groupId).pick("maxAttendees"),
  );
  if (groupLimit <= 0) return null;

  const rows = await queryAll<GroupBookingRow>(
    sql`SELECT listingAttendee.listing_id, listing.listing_type, listingAttendee.start_at, listingAttendee.end_at, listingAttendee.quantity
     FROM listing_attendees AS listingAttendee
     JOIN listings AS listing ON listing.id = listingAttendee.listing_id
     WHERE listingAttendee.listing_id IN (SELECT listing_id FROM group_listings WHERE group_id = ${groupId})`,
  );

  return groupCapOverflowDay(rows, listingId, groupLimit);
};

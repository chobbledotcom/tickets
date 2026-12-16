// effects: pure
/** The booking rows of an attendee: on one listing, and in one slot. */

import type { StoredBooking } from "#db/attendees/booking-review.ts";
import type {
  BookingSlotColumns,
  BookingSlotValues,
} from "#db/attendees/booking-slot.ts";
import {
  and,
  type Condition,
  equal,
  notEqual,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlRows } from "#db/sql.ts";
import { deleteFrom, type Write } from "#db/write.ts";

/** A test of one booking row. */
export type BookingTest = (row: Node<"listing_attendees">) => Condition[];

/** The test that keeps the rows of the attendee on the listing. */
export const attendeeListingRows =
  (attendeeId: number, listingId: number): BookingTest =>
  (row) => [equal(row.attendeeId, attendeeId), equal(row.listingId, listingId)];

/** The test that keeps the row of the attendee in the slot of `booking`. A
 *  listing booked through several paths has one row in each slot. */
export const inBookingSlot =
  (attendeeId: number, booking: BookingSlotColumns): BookingTest =>
  (row) => [
    ...attendeeListingRows(attendeeId, booking.listing_id)(row),
    equal(row.packageGroupId, booking.package_group_id),
    equal(row.parentListingId, booking.parent_listing_id),
    equal(row.startAt, booking.start_at),
  ];

export type BookingRowPin = BookingSlotColumns &
  Pick<StoredBooking, "id" | "end_at" | "quantity">;

/** Updates and deletes must find the same row, slot, end date and quantity. */
export const inBookingSnapshot =
  (attendeeId: number, booking: BookingRowPin): BookingTest =>
  (row) => [
    ...inBookingSlot(attendeeId, booking)(row),
    equal(row.id, booking.id),
    equal(row.endAt, booking.end_at),
    equal(row.quantity, booking.quantity),
  ];

export const matchingBookingListingIds = (
  attendeeId: number,
  bookings: readonly BookingSlotColumns[],
  predicate: (row: Node<"listing_attendees">) => Condition,
): SqlStatement => {
  const read = from(tables.listing_attendees).where((row) => {
    const matches = (booking: BookingSlotColumns) =>
      and(...inBookingSlot(attendeeId, booking)(row));
    return [predicate(row), or(...bookings.map(matches))];
  });
  return read.columns((row) => sql`DISTINCT ${row.listingId}`);
};

/** The delete of the booking row matching `where`, and of no other row. */
export const bookingRowDelete = (
  where: BookingTest,
): Write<"listing_attendees"> =>
  deleteFrom(tables.listing_attendees).where(where);

/** Batch guard statement that breaks NOT NULL on `listing_attendees` when the
 *  targeted booking slot satisfies `condition`. */
export const bookingRowAbortGuard = (
  attendeeId: number,
  booking: BookingSlotColumns,
  condition: (row: Node<"listing_attendees">) => Condition,
): SqlStatement => {
  const rows = from(tables.listing_attendees)
    .where(inBookingSlot(attendeeId, booking))
    .where(condition);
  return sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
    ${rows.columns(() => sql`NULL, NULL, 1`)}`;
};

/** Abort the batch if another row already occupies `slot` for `attendeeId`.
 *  Compares NULL `start_at` values as equal, unlike SQLite's unique index. */
export const bookingSlotVacantGuard = (
  attendeeId: number,
  slot: BookingSlotColumns,
  excludeRowId?: number,
): SqlStatement =>
  bookingRowAbortGuard(attendeeId, slot, (row) =>
    excludeRowId === undefined ? true : notEqual(row.id, excludeRowId),
  );

/** Curried builder that repoints child rows from copied source booking slots
 *  onto merged target rows. */
export const repointMergedBookingRows =
  (
    clauses: (
      sourceId: number,
      targetId: number,
    ) => readonly [updateClause: SqlStatement, linkMatch: SqlStatement],
  ) =>
  (
    sourceId: number,
    targetId: number,
    slots: readonly BookingSlotValues[],
  ): SqlStatement => {
    const [updateClause, linkMatch] = clauses(sourceId, targetId);
    return sql`WITH moved(listing_id, start_at, parent_listing_id, package_group_id) AS (
        VALUES ${sqlRows(slots)}
      )
      ${updateClause}
      FROM listing_attendees AS source_line
      INNER JOIN listing_attendees AS target_line
        ON target_line.attendee_id = ${targetId}
        AND target_line.listing_id = source_line.listing_id
        AND target_line.start_at IS source_line.start_at
        AND target_line.parent_listing_id = source_line.parent_listing_id
        AND target_line.package_group_id = source_line.package_group_id
      INNER JOIN moved
        ON moved.listing_id = source_line.listing_id
        AND moved.start_at IS source_line.start_at
        AND moved.parent_listing_id = source_line.parent_listing_id
        AND moved.package_group_id = source_line.package_group_id
      WHERE ${linkMatch}
        AND source_line.attendee_id = ${sourceId}`;
  };

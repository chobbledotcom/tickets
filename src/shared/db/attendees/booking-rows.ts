// effects: pure
/** The booking rows of an attendee: on one listing, and in one slot. */

import type {
  BookingSlotColumns,
  BookingSlotValues,
} from "#db/attendees/booking-slot.ts";
import { type Condition, equal, whereTail } from "#db/select/expression.ts";
import { tableNode } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlRows } from "#db/sql.ts";
import { deleteFrom, type Write } from "#db/write.ts";

/** A test of one booking row. */
type BookingTest = (row: Node<"listing_attendees">) => Condition[];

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

/** The delete of the attendee's row in the slot of `booking`, and of no other
 *  row. */
export const bookingRowDelete = (
  attendeeId: number,
  booking: BookingSlotColumns,
): Write<"listing_attendees"> =>
  deleteFrom(tables.listing_attendees).where(
    inBookingSlot(attendeeId, booking),
  );

/** Build the `WHERE ...` clause targeting one booking slot on `listingAttendee`. */
export const bookingSlotWhere = (
  attendeeId: number,
  booking: BookingSlotColumns,
  extra?: (row: Node<"listing_attendees">) => Condition,
): SqlStatement => {
  const row = tableNode(tables.listing_attendees, "listingAttendee");
  const base = inBookingSlot(attendeeId, booking)(row);
  return whereTail(extra === undefined ? base : [...base, extra(row)]);
};

/** Batch guard statement that breaks NOT NULL on `listing_attendees` when the
 *  targeted booking slot satisfies `condition`. */
export const bookingRowAbortGuard = (
  attendeeId: number,
  booking: BookingSlotColumns,
  condition: (row: Node<"listing_attendees">) => Condition,
): SqlStatement =>
  sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
    SELECT NULL, NULL, 1 FROM listing_attendees AS listingAttendee${bookingSlotWhere(
      attendeeId,
      booking,
      condition,
    )}`;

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

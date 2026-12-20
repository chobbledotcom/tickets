/**
 * Bookings from OTHER attendees whose dates overlap a day range. They feed
 * the Logistics tab's "Other Attendees" list. An operator placing one job
 * sees everyone else booked on those days, and jumps between them.
 *
 * The overlap predicate is the same `start_at < end AND end_at > start` the
 * capacity checks use (`end_at` is the exclusive end of the booked range).
 */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { pageRows } from "#db/fill-together.ts";
import type { AssignmentRow } from "#db/logistics.ts";
import { type RowsStatement, sql, sqlLiteral, typedSql } from "#db/sql.ts";

/** One overlapping booking line: the logistics leg columns plus when and
 * how many. */
export type OverlappingBooking = AssignmentRow & {
  start_at: string;
  end_at: string;
  quantity: number;
};

/**
 * Every real (quantity > 0) dated booking line from customers OTHER than
 * `attendeeId` that overlaps `[startAt, endAt)`, earliest first. Bookings
 * with no dates never overlap anything, so they are excluded by the
 * predicate itself.
 */
export const overlappingBookingsPart = (
  attendeeId: number,
  startAt: string,
  endAt: string,
) =>
  pageRows(
    typedSql<RowsStatement<OverlappingBooking>>(
      sql`SELECT listingAttendee.attendee_id, listingAttendee.listing_id,
            listingAttendee.start_at, listingAttendee.end_at,
            listingAttendee.quantity,
            listingAttendee.start_agent_id, listingAttendee.end_agent_id,
            listingAttendee.start_time, listingAttendee.end_time
     FROM listing_attendees AS listingAttendee
     JOIN attendees AS attendee ON attendee.id = listingAttendee.attendee_id
     WHERE listingAttendee.attendee_id != ${attendeeId}
       AND attendee.kind = ${sqlLiteral(ATTENDEE_KIND)}
       AND listingAttendee.quantity > 0
       AND listingAttendee.start_at < ${endAt} AND listingAttendee.end_at > ${startAt}
     ORDER BY listingAttendee.start_at, listingAttendee.attendee_id, listingAttendee.listing_id`,
    ),
  );

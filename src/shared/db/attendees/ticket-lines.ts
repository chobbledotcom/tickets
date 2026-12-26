/** The booking lines a ticket count moves over: the live ticket lines of
 * each (person, listing) pair, in the order a count fills them. */

import { uniqueListingIds } from "#booking/listing-ids.ts";
import {
  type PairBookings,
  pairBookingsOf,
  type StoredTicketLine,
  type TicketPair,
} from "#booking/ticket-moves.ts";
import {
  BOOKING_ROW,
  type BookingRow,
  IS_ATTENDEE_KIND,
  refundedForBooking,
  refundedRowOf,
} from "#db/attendees/select.ts";
import { pageRows, projectPageRows, readPart } from "#db/fill-together.ts";
import {
  and,
  greaterThan,
  hasIdsToRead,
  type IdFilter,
  idFilterSql,
  not,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, sqlList, typedSql } from "#db/sql.ts";
import { unique } from "#fp";

/** Group rosters include zero lines. Ticket links add a quantity check. */
export const customerBookings = () =>
  from(tables.listing_attendees, { attendee: {} }).where(
    () => IS_ATTENDEE_KIND,
  );

/** Neither a no-quantity line nor a refunded line holds tickets. */
export const liveTicketLine = (line: BookingRow) => {
  const refunded = refundedForBooking(refundedRowOf(line));
  return and(greaterThan(line.quantity, 0), not(refunded));
};

export const ticketLinesQuery = (
  pairs: readonly TicketPair[],
): RowsStatement<StoredTicketLine> => {
  const attendeeIds = unique(pairs.map((pair) => pair.attendeeId));
  const listingIds = uniqueListingIds(pairs);
  return typedSql(sql`SELECT id, attendee_id, listing_id, quantity, checked_in
          FROM listing_attendees AS listingAttendee
          WHERE listingAttendee.attendee_id IN (${sqlList(attendeeIds)})
            AND listingAttendee.listing_id IN (${sqlList(listingIds)})
            AND ${liveTicketLine(BOOKING_ROW)}
          ORDER BY listingAttendee.start_at, listingAttendee.id`);
};

/** Each pair's whole booking, keyed by `pairKey`. A page that shows only
 * some of a booking's lines still reads the whole booking here, because a
 * check-in moves the whole booking. */
export const pairBookingsPart = (pairs: readonly TicketPair[]) =>
  projectPageRows(pairs.length ? ticketLinesQuery(pairs) : null, (rows) =>
    pairBookingsOf(pairs, rows),
  );

export const getPairBookings = (
  pairs: readonly TicketPair[],
): Promise<PairBookings> => readPart(pairBookingsPart(pairs));

/** Live ticket lines for attendees selected by another query in the same batch. */
export const ticketLinesForAttendeeQueryPart = (attendeeIds: IdFilter) =>
  pageRows(
    hasIdsToRead(attendeeIds)
      ? typedSql<RowsStatement<StoredTicketLine>>(
          sql`SELECT id, attendee_id, listing_id, quantity, checked_in
                FROM listing_attendees AS listingAttendee
               WHERE listingAttendee.attendee_id IN (${idFilterSql(attendeeIds)})
                 AND ${liveTicketLine(BOOKING_ROW)}
               ORDER BY listingAttendee.start_at, listingAttendee.id`,
        )
      : null,
  );

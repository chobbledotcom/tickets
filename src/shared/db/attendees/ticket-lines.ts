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
  refundedForBooking,
  refundedRowOf,
} from "#db/attendees/select.ts";
import { projectPageRows, readPart } from "#db/fill-together.ts";
import { type RowsStatement, sql, sqlList, typedSql } from "#db/sql.ts";
import { unique } from "#fp";

/** Read the pairs' ticket lines. A no-quantity (quantity 0) line and a
 * refunded line are not tickets, so they never appear. */
export const ticketLinesQuery = (
  pairs: readonly TicketPair[],
): RowsStatement<StoredTicketLine> => {
  const attendeeIds = unique(pairs.map((pair) => pair.attendeeId));
  const listingIds = uniqueListingIds(pairs);
  return typedSql(sql`SELECT id, attendee_id, listing_id, quantity, checked_in
          FROM listing_attendees AS listingAttendee
          WHERE listingAttendee.attendee_id IN (${sqlList(attendeeIds)})
            AND listingAttendee.listing_id IN (${sqlList(listingIds)})
            AND listingAttendee.quantity > 0
            AND NOT (${refundedForBooking(refundedRowOf(BOOKING_ROW))})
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

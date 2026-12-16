// effects: pure
/**
 * Attendee table row construction — the one place that turns attendee booking
 * lines into `AttendeeTableRow`s for the unified attendee table.
 *
 * This module is pure: callers fetch (and decrypt) the attendees and listings.
 * These helpers only reshape them.
 */

import type { PairBooking, PairBookings } from "#booking/ticket-moves.ts";
import type { BookingLine } from "#db/attendee-types.ts";
import { compact, requiredMapValue, sumOf } from "#fp";
import { mapGroupedRows } from "#shared/fp-records.ts";
import { pairKey } from "#shared/keys.ts";
import { requireValue } from "#shared/required-value.ts";
import type { DisplayAttendee, NamedRecord } from "#types";

/** A single row in the attendee table: an attendee plus the listings the row
 * covers, in display order. Roster and check-in tables render one row for each
 * booking line. The browsing tables group an attendee's lines into one row. */
export type AttendeeTableRow = {
  attendee: DisplayAttendee;
  booking?: PairBooking;
  /** The booking line of a row that shows one line. A row that groups an
   * attendee's lines has none. */
  line?: BookingLine;
  listings: NamedRecord[];
};

/** One table row for a single booking line. Used by the roster, check-in,
 * calendar, and group tables, where each line keeps its own date, quantity,
 * and per-listing check-in action. */
export const attendeeLineRow = (
  attendee: DisplayAttendee & BookingLine,
  listing: NamedRecord,
): AttendeeTableRow => ({
  attendee,
  line: attendee,
  listings: [{ id: listing.id, name: listing.name }],
});

/** Attach each line's whole booking on its listing, read by `getPairBookings`.
 * A page can show only some of a pair's lines — one date, one filter. The
 * check-in controls must still see the whole booking a check-in moves. */
export const withPairBookings =
  (bookings: PairBookings) =>
  (rows: readonly AttendeeTableRow[]): AttendeeTableRow[] =>
    rows.map((row) => {
      const listing = requireValue(
        row.listings[0],
        "Attendee row has no listing",
      );
      const key = pairKey(row.attendee.id, listing.id);
      return {
        ...row,
        booking: requiredMapValue(bookings, key),
      };
    });

/**
 * Each row's listings keep `orderedListings` order, so the Listings cell
 * matches the listings page.
 *
 * A line whose listing is absent from that set is the LEFT-JOIN
 * `listing_id = 0` broken-linkage sentinel. It is dropped, and an attendee with
 * no surviving listing is omitted entirely.
 */
export const groupAttendeeRows = (
  attendees: DisplayAttendee[],
  orderedListings: readonly NamedRecord[],
): AttendeeTableRow[] =>
  compact(
    mapGroupedRows(
      attendees,
      (a) => a.id,
      (_id, firstLine, lines): AttendeeTableRow | null => {
        const bookedIds = new Set(lines.map((line) => line.listing_id));
        const listings = orderedListings
          .filter((listing) => bookedIds.has(listing.id))
          .map((listing) => ({ id: listing.id, name: listing.name }));
        if (listings.length === 0) return null;
        const quantity = sumOf((line: DisplayAttendee) => line.quantity)(lines);
        return { attendee: { ...firstLine, quantity }, listings };
      },
    ),
  );

/**
 * Previous bookings for the attendee Overview and Contact History panels.
 */

import {
  type AttendeeBookingRows,
  getAttendeeBookingRowsByTokens,
} from "#db/attendees/tokens.ts";
import type { ContactPreferenceRow } from "#db/contact-preferences.ts";
import { type BookingToken, decodeBookingTokens } from "#db/contact-tokens.ts";
import {
  type AttendeeContactHashes,
  presentContactHashes,
} from "#features/contact-history/records.ts";
import type { AttendeeStatus } from "#features/statuses/db.ts";
import { mapNotNullish, unique } from "#fp";
import type { PreviousBooking } from "#templates/admin/attendee-page.tsx";

/** Build one Previous bookings row from already-loaded booking rows. */
const previousBookingRow = (
  booked: AttendeeBookingRows,
  statusNameById: Map<number, string>,
): PreviousBooking => ({
  attendeeId: booked.id,
  created: booked.created,
  items: booked.bookings.map((line) => ({
    checkedIn: line.checked_in,
    listingId: line.listing_id,
    name: line.listing_name,
    quantity: line.quantity,
  })),
  statusName: statusNameById.get(booked.status_id ?? -1) ?? null,
  totalValue: booked.total_value,
});

/** Resolve previous bookings from already-loaded contact preference rows and
 * statuses (one batched round trip when previous tokens exist, zero when none). */
export const loadPreviousBookingsFromRows = async (
  currentTicketToken: string,
  hashes: AttendeeContactHashes,
  rowsByHash: ReadonlyMap<string, ContactPreferenceRow>,
  privateKey: CryptoKey,
  statuses: readonly AttendeeStatus[],
) => {
  const tokenLists = await Promise.all(
    presentContactHashes(hashes).map((hash) =>
      decodeBookingTokens(
        rowsByHash.get(hash)?.attendeeTokensBlob ?? null,
        privateKey,
      ),
    ),
  );
  const otherToken = mapNotNullish(({ token }: BookingToken) =>
    token === currentTicketToken ? null : token,
  );
  const tokens = unique(tokenLists.flatMap(otherToken));
  const { orders, pastOrderCount, pastOrderValue } =
    await getAttendeeBookingRowsByTokens(tokens);
  const statusNameById = new Map(
    statuses.map((status) => [status.id, status.name]),
  );

  return {
    pastOrderCount,
    pastOrderValue,
    previousBookings: orders.map((order) =>
      previousBookingRow(order, statusNameById),
    ),
  };
};

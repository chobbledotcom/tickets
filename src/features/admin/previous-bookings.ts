/**
 * Previous bookings for the attendee Overview and Contact History panels.
 */

import type { AttendeeStatus } from "#db/attendee-statuses.ts";
import {
  type AttendeeBookingRows,
  getAttendeeBookingRowsByTokens,
} from "#db/attendees/tokens.ts";
import type { ContactPreferenceRow } from "#db/contact-preferences.ts";
import {
  type BookingToken,
  decodeRecentBookingTokens,
} from "#db/contact-tokens.ts";
import { compact, unique } from "#fp";
import {
  type AttendeeContactHashes,
  presentContactHashes,
} from "#routes/admin/contact-records.ts";
import type { PreviousBooking } from "#templates/admin/attendee-page.tsx";

const PREVIOUS_BOOKINGS_LIMIT = 100;
const TOKENS_PER_CHANNEL_LIMIT = PREVIOUS_BOOKINGS_LIMIT * 4;

const newestTokensForChannel = (
  tokens: BookingToken[],
  currentToken: string,
): string[] =>
  tokens
    .map((entry) => entry.token)
    .filter((token) => token !== currentToken)
    .slice(-TOKENS_PER_CHANNEL_LIMIT)
    .reverse();

const cappedTokensFor = (
  tokenLists: BookingToken[][],
  currentToken: string,
): string[] =>
  unique(
    tokenLists.flatMap((tokens) =>
      newestTokensForChannel(tokens, currentToken),
    ),
  );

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
): Promise<PreviousBooking[]> => {
  const present = presentContactHashes(hashes);
  if (present.length === 0) return [];
  const tokenLists = await Promise.all(
    present.map((hash) =>
      decodeRecentBookingTokens(
        rowsByHash.get(hash)?.attendeeTokensBlob ?? null,
        privateKey,
        TOKENS_PER_CHANNEL_LIMIT,
      ),
    ),
  );
  const tokens = cappedTokensFor(tokenLists, currentTicketToken);
  if (tokens.length === 0) return [];

  const resolvedRaw = await getAttendeeBookingRowsByTokens(tokens);
  const resolved = compact(resolvedRaw).filter(
    (booking) => booking.bookings.length > 0,
  );
  if (resolved.length === 0) return [];

  const statusNameById = new Map(
    statuses.map((status) => [status.id, status.name]),
  );

  return resolved
    .map((booked) => previousBookingRow(booked, statusNameById))
    .sort((left, right) => right.created.localeCompare(left.created))
    .slice(0, PREVIOUS_BOOKINGS_LIMIT);
};

import type { AttendeeCoreBundle } from "#db/attendees/page-read.ts";
import { readBatch } from "#db/read.ts";
import { bookingItemReads } from "#db/stock/kit-reads.ts";
import { poolsForListings } from "#db/stock/pool-listings.ts";
import { requiredMapValue, unique } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import {
  type BookingNeeds,
  bookingNeedsFor,
} from "#shared/stock/kit-counts.ts";

export type BookingStock = BookingPeriod & {
  readonly bookingId: number;
  readonly listingName: string;
  readonly quantity: number;
  readonly needs: BookingNeeds;
};

const readBookingKits = async (listingId: number[]) => {
  const [items, direct, parts, pools] = await readBatch([
    ...bookingItemReads(listingId),
    poolsForListings(listingId),
  ]);
  return bookingNeedsFor(items, direct, parts, pools);
};

/** The attendee page already has the booking dates and the refund decision. */
export const loadBookingStock = async ({
  existing,
  bookedListings,
}: Pick<AttendeeCoreBundle, "existing" | "bookedListings">): Promise<
  BookingStock[]
> => {
  const lines = existing.filter(
    ({ booking }) => booking.quantity > 0 && !booking.refunded,
  );
  if (!lines.length) return [];
  const listingIds = unique(lines.map(({ booking }) => booking.listing_id));
  const needsFor = await readBookingKits(listingIds);
  return lines.map(({ booking }) => {
    const { date, name } = requiredMapValue(bookedListings, booking.listing_id);
    return {
      bookingId: booking.id,
      date,
      endAt: booking.end_at,
      listingName: name,
      needs: needsFor(booking.listing_id, booking.quantity),
      quantity: booking.quantity,
      startAt: booking.start_at,
    };
  });
};

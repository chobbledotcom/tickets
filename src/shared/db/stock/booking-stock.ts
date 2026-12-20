import { uniqueListingIds } from "#booking/listing-ids.ts";
import type { AttendeeCoreBundle } from "#db/attendees/page-read.ts";
import { readBatchPrimary } from "#db/read.ts";
import { settingsRead } from "#db/settings/read.ts";
import { availabilityQuery } from "#db/stock/booking-availability.ts";
import { bookingItemReads } from "#db/stock/kit-reads.ts";
import { poolsForListings } from "#db/stock/pool-listings.ts";
import { mapNotNullish, requiredMapValue } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  availabilityPage,
  type BookingAvailability,
  stockCheck,
  stockCheckDayOrNull,
} from "#shared/stock/booking-availability.ts";
import {
  type BookingNeeds,
  bookingNeedsFor,
} from "#shared/stock/kit-counts.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type Order = Pick<AttendeeCoreBundle, "existing" | "bookedListings">;

/** The attendee page already has the booking dates and the refund decision. */
const stockLines = ({ existing, bookedListings }: Order) => {
  const timezone = settingsRead.timezone;
  const checkDay = stockCheckDayOrNull(todayDateInTz(timezone), timezone);
  return mapNotNullish(({ booking }: Order["existing"][number]) => {
    if (booking.quantity <= 0 || booking.refunded) return null;
    const listingId = booking.listing_id;
    const { date, name } = requiredMapValue(bookedListings, listingId);
    const period = { date, endAt: booking.end_at, startAt: booking.start_at };
    return {
      ...period,
      bookingId: booking.id,
      checkDay: checkDay(period),
      listingId,
      listingName: name,
      quantity: booking.quantity,
    };
  })(existing);
};

export type BookingStock = BookingPeriod & {
  readonly bookingId: number;
  readonly checkDay: DateString | null;
  readonly listingName: string;
  readonly quantity: number;
  readonly needs: BookingNeeds;
};

/** Read the needs and the requested page of choices in the same stock snapshot. */
export const loadBookingStock = async (
  order: Order,
  query: URLSearchParams,
): Promise<{
  bookings: BookingStock[];
  availability: BookingAvailability;
}> => {
  const lines = stockLines(order);
  const check = stockCheck(query, lines);
  if (check.kind !== "check" && !lines.length)
    return { availability: check, bookings: [] };
  const listingIds = uniqueListingIds(lines);
  const extra = check.kind === "check" ? [await availabilityQuery(check)] : [];
  const [items, direct, parts, pools, page] = await readBatchPrimary([
    ...bookingItemReads(listingIds),
    poolsForListings(listingIds),
    ...extra,
  ]);
  const needsFor = bookingNeedsFor(items, direct, parts, pools);
  return {
    availability:
      check.kind === "check"
        ? availabilityPage(
            check.selection,
            requireValue(page, "Missing stock page"),
          )
        : check,
    bookings: lines.map(({ listingId, ...booking }) => ({
      ...booking,
      needs: needsFor(listingId, booking.quantity),
    })),
  };
};

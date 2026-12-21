import { uniqueListingIds } from "#booking/listing-ids.ts";
import type { AttendeeCoreBundle } from "#db/attendees/page-read.ts";
import { readBatchPrimary } from "#db/read.ts";
import { settingsRead } from "#db/settings/read.ts";
import { availabilityQuery } from "#db/stock/booking-availability.ts";
import { bookingItemReads } from "#db/stock/kit-reads.ts";
import { poolsForListings } from "#db/stock/pool-listings.ts";
import { reviewedUnit } from "#db/stock/reservation-command.ts";
import { bookingReservations } from "#db/stock/reservations.ts";
import { mapNotNullish, requiredMapValue } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  availabilityPage,
  type BookingAvailability,
  stockCheck,
  stockWindowOrNull,
} from "#shared/stock/booking-availability.ts";
import {
  type BookingNeeds,
  bookingNeedsFor,
} from "#shared/stock/kit-counts.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type Order = Pick<
  AttendeeCoreBundle,
  "attendee" | "existing" | "bookedListings"
>;

/** The attendee page already has the booking dates and the refund decision. */
const stockLines = ({ attendee, existing, bookedListings }: Order) => {
  const timezone = settingsRead.timezone;
  const windowFor = stockWindowOrNull(todayDateInTz(timezone), timezone);
  return mapNotNullish(({ booking }: Order["existing"][number]) => {
    if (booking.quantity <= 0 || booking.refunded) return null;
    const listingId = booking.listing_id;
    const { date, name } = requiredMapValue(bookedListings, listingId);
    const period = { date, endAt: booking.end_at, startAt: booking.start_at };
    return {
      ...period,
      attendeeId: attendee.id,
      bookingId: booking.id,
      listingId,
      listingName: name,
      quantity: booking.quantity,
      window: windowFor(period),
    };
  })(existing);
};

export type BookingStock = BookingPeriod & {
  readonly bookingId: number;
  readonly checkDay: DateString | null;
  readonly listingName: string;
  readonly quantity: number;
  readonly needs: BookingNeeds;
  readonly reservations: readonly {
    id: number;
    stockItemId: number;
    revision: number;
    name: string;
    sku: string;
  }[];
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
  const [items, direct, parts, pools, claims, page] = await readBatchPrimary([
    ...bookingItemReads(listingIds),
    poolsForListings(listingIds),
    bookingReservations(lines.map((line) => line.bookingId)),
    ...extra,
  ]);
  const reservations = Map.groupBy(claims, (row) => row.bookingId);
  const needsFor = bookingNeedsFor(items, direct, parts, pools);
  return {
    availability:
      check.kind === "check"
        ? availabilityPage(
            check.selection,
            requireValue(page, "Missing stock page").map(reviewedUnit(check)),
          )
        : check,
    bookings: lines.map(({ listingId, window, ...booking }) => ({
      ...booking,
      checkDay: window?.day ?? null,
      needs: needsFor(listingId, booking.quantity),
      reservations: reservations.get(booking.bookingId) ?? [],
    })),
  };
};

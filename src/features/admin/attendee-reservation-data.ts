import type { AttendeeCoreBundle } from "#db/attendees/page-read.ts";
import {
  knownPart,
  type PagePart,
  primaryPageRows,
  projectPart,
} from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { customerReservations } from "#db/stock/reservations.ts";
import { requiredMapValue } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { todayInTz } from "#shared/timezone.ts";
import { bookingStockPath } from "#templates/admin/stock/booking-link.ts";

export type CustomerReservation = BookingPeriod &
  Pick<BookingStock, "bookingId" | "listingName"> &
  Pick<
    BookingStock["reservations"][number],
    "name" | "quantity" | "sku" | "stockItemId"
  > & {
    readonly bookingHref: string;
  };

/** One listing can have several bookings on different dates. */
export const customerReservationsPart = ({
  attendee,
  bookedListings,
  existing,
}: AttendeeCoreBundle): PagePart<CustomerReservation[]> => {
  if (!settingsRead.features.warehouse) return knownPart([]);
  const ids = existing.map(({ booking }) => booking.id);
  const reservations = primaryPageRows(customerReservations(ids));
  return projectPart(reservations, (rows) => {
    if (!rows.length) return [];
    const bookings = new Map(
      existing.map(({ booking }) => [booking.id, booking]),
    );
    const href = bookingStockPath(todayInTz(settingsRead.timezone));
    return rows.map((row) => {
      const booking = requiredMapValue(bookings, row.bookingId);
      const listing = requiredMapValue(bookedListings, booking.listing_id);
      return {
        ...row,
        bookingHref: href(attendee.id, row.bookingId, row.lastDay),
        date: listing.date,
        endAt: booking.end_at,
        listingName: listing.name,
        startAt: booking.start_at,
      };
    });
  });
};

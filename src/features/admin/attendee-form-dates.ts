// effects: pure
/**
 * Shared dates and stored bookings derived from the attendee form's listing
 * lines.
 *
 * The form holds one shared date range for every daily listing the attendee
 * books. These helpers read that range out of the attendee's existing booking
 * rows. They project the form's lines into the read-only booking summaries the
 * attendee page shows.
 */

import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import type { BookedListingMeta } from "#db/attendees/page-read.ts";
import { mapNotNullish } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { DAY_MS } from "#shared/time-constants.ts";

/**
 * A read-only summary of one listing the attendee currently books — quantity,
 * dates, status — shown in the bookings table at the top of the edit page.
 */
export type AttendeeBooking = {
  date: string;
  listingId: number;
  listingName: string;
  listingActive: boolean;
  quantity: number;
  startAt: string | null;
  endAt: string | null;
  checkedIn: number;
  refunded: boolean;
  /** The parent listing this booking was chosen under as an add-on (a folded
   * child), or 0 when it is an ordinary standalone booking. */
  parentListingId: number;
};

/** The shared date range implied by an attendee's existing daily bookings. */
export type SharedDates = {
  /** Shared start date (YYYY-MM-DD), or "" when there are no daily bookings. */
  startDate: string;
  /** Shared day count (≥ 1). */
  dayCount: number;
  /** True when the existing daily bookings disagree on start date or duration. */
  hasMixedTimings: boolean;
};

type BookingDates = Pick<ListingAttendeeRow, "start_at" | "end_at">;

/** Whole-day span of a stored booking row. A row with no range, or a range
 * shorter than one day, spans one day. */
export const bookingDurationDays = (booking: BookingDates): number => {
  if (!booking.start_at || !booking.end_at) return 1;
  const ms =
    new Date(booking.end_at).getTime() - new Date(booking.start_at).getTime();
  const days = Math.round(ms / DAY_MS);
  return days >= 1 ? days : 1;
};

/**
 * Project stored booking rows and their listing metadata into read-only
 * Overview booking summaries without loading the full listings catalog.
 */
export const bookingsFromExisting = (
  existing: readonly ExistingLine[],
  bookedListings: ReadonlyMap<number, BookedListingMeta>,
): AttendeeBooking[] =>
  mapNotNullish(({ booking }: ExistingLine): AttendeeBooking | null => {
    const meta = bookedListings.get(booking.listing_id);
    if (meta === undefined) return null;
    return {
      checkedIn: booking.checked_in,
      date: meta.date,
      endAt: booking.end_at,
      listingActive: meta.active,
      listingId: booking.listing_id,
      listingName: meta.name,
      parentListingId: booking.parent_listing_id,
      quantity: booking.quantity,
      refunded: Boolean(booking.refunded),
      startAt: booking.start_at,
    };
  })([...existing]);

/**
 * Derive the shared date range from an attendee's existing bookings. Only dated
 * (daily) rows count. When they agree, that range is returned. When they
 * disagree, it seeds from the earliest start and longest duration. An edit
 * preserves each existing range unless the operator changes the shared one.
 */
export const resolveSharedDates = (
  bookings: readonly BookingDates[],
): SharedDates => {
  const dated = mapNotNullish((b: BookingDates) =>
    b.start_at && b.end_at
      ? {
          duration: bookingDurationDays(b),
          startDate: b.start_at.slice(0, 10),
        }
      : null,
  )(bookings);
  const [first] = dated;
  if (first === undefined) {
    return { dayCount: 1, hasMixedTimings: false, startDate: "" };
  }
  const allSame = dated.every(
    (d) => d.startDate === first.startDate && d.duration === first.duration,
  );
  if (allSame) {
    return {
      dayCount: first.duration,
      hasMixedTimings: false,
      startDate: first.startDate,
    };
  }
  return {
    dayCount: Math.max(...dated.map((d) => d.duration)),
    hasMixedTimings: true,
    startDate: requireValue(
      dated.map((d) => d.startDate).toSorted()[0],
      "Dated bookings are non-empty",
    ),
  };
};

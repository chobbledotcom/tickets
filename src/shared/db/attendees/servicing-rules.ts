// effects: pure
/**
 * Validation, holds and revision checks for service events.
 */

import type {
  AttendeeInput,
  AttendeePii,
  DesiredListingLine,
  ListingAttendeeRow,
  ListingBooking,
} from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import {
  type BookingSlotColumns,
  bookingSlotKey,
  slotOfRow,
} from "#db/attendees/booking-slot.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import type {
  ServicingEvent,
  ServicingEventInput,
} from "#db/attendees/servicing.ts";
import { ServicingInputError } from "#db/attendees/servicing-errors.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { requiredMapValue } from "#fp";
import { attendeeFailureFormatter } from "#shared/attendee-failures.ts";
import { BLANK_CONTACT_INFO } from "#shared/contact-info.ts";
import { namedError } from "#shared/named-error.ts";
import { requireValue } from "#shared/required-value.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { clampDurationDays, type ListingType } from "#types";

const NAME_REQUIRED = "name is required";
const INVALID_BOOKINGS = "servicing event must hold at least one capacity slot";
const DUPLICATE_LISTINGS = "servicing event can hold each listing only once";
const INVALID_DATE = "service date must be YYYY-MM-DD";

const hasNonPositiveQuantity = (booking: ListingBooking): boolean =>
  (booking.quantity ?? 1) <= 0;

const hasDuplicateListing = (bookings: readonly ListingBooking[]): boolean =>
  new Set(bookings.map((booking) => booking.listingId)).size !==
  bookings.length;

const validatedServicingName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) throw new ServicingInputError(NAME_REQUIRED);
  return trimmed;
};

/** Validate a service event create or edit input and return its trimmed name.
 *  Empty bookings are allowed for unlinked service events, while every listed
 *  booking must request a positive quantity on a distinct listing. */
export const assertServicingInput = (input: ServicingEventInput): string => {
  const name = validatedServicingName(input.name);
  if (input.bookings.some(hasNonPositiveQuantity)) {
    throw new ServicingInputError(INVALID_BOOKINGS);
  }
  if (hasDuplicateListing(input.bookings)) {
    throw new ServicingInputError(DUPLICATE_LISTINGS);
  }
  if (
    input.date !== undefined &&
    input.date !== null &&
    !isIsoDate(input.date)
  ) {
    throw new ServicingInputError(INVALID_DATE);
  }
  return name;
};

/** Keep the job date even if a listing deletion removes its last dated hold. */
export const resolvedServiceDate = (
  input: Pick<ServicingEventInput, "bookings" | "date">,
  previousDate: string | null = null,
): string | null =>
  input.bookings.reduce<string | null>(
    (first, { date }) =>
      date && (first === null || date < first) ? date : first,
    null,
  ) ?? (input.date === undefined ? previousDate : input.date);

/** Format a capacity refusal message for a service event save. */
export const formatServicingCapacityError = attendeeFailureFormatter({
  fallback: "Failed to save the service event. Please try again.",
  generic: "Not enough spots available.",
  withName: (name) => `Not enough spots available for: ${name}`,
});

/** Build the attendee-create payload for a new service event. */
export const normalizedCreateInput = (
  input: ServicingEventInput,
  name: string,
): AttendeeInput => ({
  ...BLANK_CONTACT_INFO,
  ...(input.allowOverbook !== undefined
    ? { allowOverbook: input.allowOverbook }
    : {}),
  bookings: input.bookings,
  kind: SERVICING_KIND,
  name,
  paymentId: "",
  remainingBalance: 0,
  serviceDate: resolvedServiceDate(input),
  statusId: null,
});

/** The row fields a booking's span, slot path, and quantity come from. */
export type BookingSpanRow = Pick<
  ListingAttendeeRow,
  "start_at" | "end_at" | "listing_id" | "quantity"
> & {
  readonly package_group_id?: number;
  readonly parent_listing_id?: number;
};

/** Compute clamped booking duration in days from start and end timestamps. */
export const durationDaysFromRow = (
  row: BookingSpanRow,
): number | undefined => {
  if (!row.start_at || !row.end_at) return;
  const ms = new Date(row.end_at).getTime() - new Date(row.start_at).getTime();
  return clampDurationDays(Math.round(ms / DAY_MS));
};

/** Map a booking span row to its listing booking representation. */
export const bookingFromRow = (row: BookingSpanRow): ListingBooking => {
  const date = row.start_at ? row.start_at.slice(0, 10) : null;
  const durationDays = durationDaysFromRow(row);
  return {
    date,
    ...(date && durationDays !== undefined ? { durationDays } : {}),
    listingId: row.listing_id,
    ...(row.package_group_id ? { packageGroupId: row.package_group_id } : {}),
    ...(row.parent_listing_id
      ? { parentListingId: row.parent_listing_id }
      : {}),
    quantity: row.quantity,
  };
};

const lineKeyForInput = (
  booking: ListingBooking,
  existingBySlot: ReadonlyMap<string, string>,
): { exists: boolean; key: string } => {
  const { startAt } = dateToStartEnd(
    booking.date ?? null,
    booking.durationDays ?? 1,
  );
  const slot = bookingSlotKey(
    booking.listingId,
    startAt,
    booking.parentListingId ?? 0,
    booking.packageGroupId ?? 0,
  );
  const key = existingBySlot.get(slot) ?? "";
  return { exists: key !== "", key };
};

type ExistingHold = ExistingLine<BookingSlotColumns & BookingSpanRow>;

/** Each parent and package path identifies a separate hold. */
export const desiredLines = (
  input: ServicingEventInput,
  existing: ExistingHold[],
): DesiredListingLine[] => {
  const existingBySlot = new Map(
    existing.map(({ key, booking }) => [
      bookingSlotKey(...slotOfRow(booking)),
      key,
    ]),
  );
  return input.bookings.map((booking) => {
    const date = booking.date ?? null;
    const durationDays = clampDurationDays(booking.durationDays ?? 1);
    return {
      ...lineKeyForInput(booking, existingBySlot),
      date,
      durationDays,
      listingId: booking.listingId,
      packageGroupId: booking.packageGroupId ?? 0,
      parentListingId: booking.parentListingId ?? 0,
      quantity: booking.quantity ?? 1,
    };
  });
};

/** Rebuild desired lines from an attendee's current booking rows. */
export const desiredLinesFromExisting = (
  existing: ExistingHold[],
): DesiredListingLine[] =>
  existing.map(({ key, booking }) => ({
    date: booking.start_at?.slice(0, 10) ?? null,
    durationDays: durationDaysFromRow(booking) ?? 1,
    exists: true,
    key,
    listingId: booking.listing_id,
    packageGroupId: booking.package_group_id,
    parentListingId: booking.parent_listing_id,
    quantity: booking.quantity,
  }));

/** Build the empty-contact PII payload stored for a service event. */
export const servicingPii = (
  name: string,
  ticketToken: string,
): AttendeePii => ({
  ...BLANK_CONTACT_INFO,
  lat: "",
  lng: "",
  name,
  payment_id: "",
  ticket_token: ticketToken,
});

/** Build the create input used when duplicating an existing service event. */
export const buildDuplicateServicingInput = (
  event: ServicingEvent,
): ServicingEventInput => ({
  bookings: event.bookings,
  date: event.date,
  name: event.name,
});

export const SERVICING_NOT_FOUND = "servicing event not found";
export const STALE_SERVICING_EDIT = "servicing event changed concurrently";

/** Thrown when a service event edit conflicts with a newer saved state. */
export class StaleServicingEditError extends namedError(
  "StaleServicingEditError",
) {
  constructor(readonly current: ServicingEvent) {
    super(STALE_SERVICING_EDIT);
  }
}

const canonicalBookingKey =
  (listingTypes: ReadonlyMap<number, ListingType>) =>
  (booking: ListingBooking): string =>
    [
      booking.listingId,
      requiredMapValue(listingTypes, booking.listingId),
      booking.date ?? "",
      booking.durationDays ?? 1,
      booking.quantity ?? 1,
      ...(booking.parentListingId || booking.packageGroupId
        ? [booking.parentListingId ?? 0, booking.packageGroupId ?? 0]
        : []),
    ].join(":");

/** Deterministic fingerprint of a service event's editable details and holds. */
export const servicingStateRevision = (
  event: Pick<ServicingEvent, "bookings" | "date" | "listingTypes" | "name">,
): string =>
  JSON.stringify([
    event.name,
    event.date ?? "",
    event.bookings.map(canonicalBookingKey(event.listingTypes)).toSorted(),
  ]);

/** One stored hold row with its listing's current scheduling type. */
export type GuardedHoldRow = BookingSpanRow & {
  readonly listing_type: ListingType | null;
};

/** Canonical signature of stored `listing_attendees` rows for one service event. */
export const holdsSignatureFromRows = (
  rows: readonly (BookingSlotColumns & GuardedHoldRow)[],
): string =>
  rows
    .map(
      (row) =>
        `${row.listing_id}:${requireValue(row.listing_type, "Held listing type")}:${row.start_at ?? ""}:${row.end_at ?? ""}:${row.quantity}:${row.parent_listing_id}:${row.package_group_id}`,
    )
    .toSorted()
    .join(",");

/** SQLite guard that aborts an edit batch if the service event, its holds, or
 * a held listing's type changed after the revision check. */
export const servicingRevisionGuardSql = (
  attendeeId: number,
  snapshot: {
    readonly holdsSignature: string;
    readonly piiBlob: string;
    readonly serviceDate: string | null;
  },
): SqlStatement => {
  const holdsSql = sql`(SELECT COALESCE(GROUP_CONCAT(entry, ',' ORDER BY entry), '') FROM (
    SELECT hold.listing_id || ':' || listing.listing_type || ':' || COALESCE(hold.start_at, '') || ':' || COALESCE(hold.end_at, '') || ':' ||
           hold.quantity || ':' || hold.parent_listing_id || ':' || hold.package_group_id AS entry
      FROM listing_attendees AS hold
      JOIN listings AS listing ON listing.id = hold.listing_id
     WHERE hold.attendee_id = ${attendeeId}
  ))`;
  return sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
    SELECT NULL, NULL, 1
    WHERE NOT EXISTS (
      SELECT 1 FROM attendees
       WHERE id = ${attendeeId}
         AND pii_blob = ${snapshot.piiBlob}
         AND service_date IS ${snapshot.serviceDate}
         AND ${holdsSql} = ${snapshot.holdsSignature}
    )`;
};

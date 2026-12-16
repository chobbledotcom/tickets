// effects: pure
/**
 * Pure validation, booking-line mapping, and cost reference rules for service
 * events.
 */

import { KIND } from "#accounting/kinds.ts";
import type {
  AttendeeInput,
  AttendeePii,
  DesiredListingLine,
  ListingAttendeeRow,
  ListingBooking,
} from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import { bookingSlotKey, slotOfRow } from "#db/attendees/booking-slot.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import type {
  RecordServiceCostInput,
  ServicingEvent,
  ServicingEventInput,
} from "#db/attendees/servicing.ts";
import { attendeeFailureFormatter } from "#shared/attendee-failures.ts";
import { BLANK_CONTACT_INFO } from "#shared/contact-info.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { clampDurationDays } from "#types";

const NAME_REQUIRED = "name is required";
const INVALID_BOOKINGS = "servicing event must hold at least one capacity slot";

const hasNonPositiveQuantity = (booking: ListingBooking): boolean =>
  (booking.quantity ?? 1) <= 0;

const validatedServicingName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(NAME_REQUIRED);
  return trimmed;
};

const requireServicingBookings = (
  bookings: ListingBooking[],
  positiveQuantities: boolean,
): void => {
  if (bookings.length === 0) {
    throw new Error(INVALID_BOOKINGS);
  }
  if (positiveQuantities && bookings.some(hasNonPositiveQuantity)) {
    throw new Error(INVALID_BOOKINGS);
  }
};

const servicingInputAsserter =
  (positiveQuantities: boolean) =>
  (input: ServicingEventInput): string => {
    const name = validatedServicingName(input.name);
    requireServicingBookings(input.bookings, positiveQuantities);
    return name;
  };

/** Validate a create input for a service event and return its trimmed name. */
export const assertServicingInput = servicingInputAsserter(true);

/** Validate an edit input for a service event and return its trimmed name. */
export const assertServicingEditInput = servicingInputAsserter(false);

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

/** Map edited servicing bookings onto desired lines, matching full slot identity. */
export const desiredLines = (
  input: ServicingEventInput,
  existing: Array<{ key: string; booking: ListingAttendeeRow }>,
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
  existing: ExistingLine[],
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
  name: event.name,
});

/** Deterministic reference parts for a recorded service cost transfer. */
export const costReferenceParts = (input: RecordServiceCostInput) =>
  [
    KIND.serviceCost,
    input.reference ?? input.servicingId,
    input.listingId,
    input.occurredAt,
    input.amount,
  ] as const;

/** Error message thrown when an idempotency key is reused with changed data. */
export const COST_REPLAY_MISMATCH =
  "A different service cost was already recorded for this request. " +
  "Reload the page and re-enter the cost.";

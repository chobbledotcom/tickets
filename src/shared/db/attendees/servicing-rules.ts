// effects: pure
/**
 * Pure validation, booking-line mapping, and cost reference rules for service
 * events.
 */

import {
  BUSINESS_COST,
  businessCostAccount,
  costAccount,
} from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import type {
  AttendeeInput,
  AttendeePii,
  DesiredListingLine,
  ListingAttendeeRow,
  ListingBooking,
} from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import type { BookingSlotColumns } from "#db/attendees/booking-slot.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import type {
  RecordServiceCostInput,
  ServicingEvent,
  ServicingEventInput,
} from "#db/attendees/servicing.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { attendeeFailureFormatter } from "#shared/attendee-failures.ts";
import { BLANK_CONTACT_INFO } from "#shared/contact-info.ts";
import type { AccountRef } from "#shared/ledger/types.ts";
import { namedError } from "#shared/named-error.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { clampDurationDays } from "#types";

const NAME_REQUIRED = "name is required";
const INVALID_BOOKINGS = "servicing event must hold at least one capacity slot";
const INVALID_DATE = "service date must be YYYY-MM-DD";

const hasNonPositiveQuantity = (booking: ListingBooking): boolean =>
  (booking.quantity ?? 1) <= 0;

const validatedServicingName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(NAME_REQUIRED);
  return trimmed;
};

/** Validate a service event create or edit input and return its trimmed name.
 *  Empty bookings are allowed for unlinked service events, while every listed
 *  booking must request a positive quantity. */
export const assertServicingInput = (input: ServicingEventInput): string => {
  const name = validatedServicingName(input.name);
  if (input.bookings.some(hasNonPositiveQuantity)) {
    throw new Error(INVALID_BOOKINGS);
  }
  if (
    input.date !== undefined &&
    input.date !== null &&
    !isIsoDate(input.date)
  ) {
    throw new Error(INVALID_DATE);
  }
  return name;
};

/** Optional YYYY-MM-DD stored on `attendees.service_date`. Daily holds keep
 *  their date on `listing_attendees.start_at`, while standard holds and
 *  unlinked events store their job date on `attendees.service_date`. */
export const resolvedServiceDate = (
  input: Pick<ServicingEventInput, "bookings" | "date">,
): string | null =>
  input.bookings.some((booking) => Boolean(booking.date))
    ? null
    : (input.date ?? null);

/** The ledger target of a service cost: either a held listing's `cost:L`
 *  account or the service event's own `business_cost:S` account. */
export type ServiceCostTarget =
  | { kind: "business"; servicingId: number }
  | { kind: "listing"; listingId: number };

/** Map a service-cost write input onto its ledger target. */
export const costTargetForInput = (
  input: Pick<RecordServiceCostInput, "listingId" | "servicingId">,
): ServiceCostTarget =>
  input.listingId === null
    ? { kind: "business", servicingId: input.servicingId }
    : { kind: "listing", listingId: input.listingId };

/** Ledger account backing a service-cost target. */
export const costAccountForTarget = (target: ServiceCostTarget): AccountRef =>
  target.kind === "business"
    ? businessCostAccount(target.servicingId)
    : costAccount(target.listingId);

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

/** The row fields a booking's span and quantity come from. */
export type BookingSpanRow = Pick<
  ListingAttendeeRow,
  "start_at" | "end_at" | "listing_id" | "quantity"
>;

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
    quantity: row.quantity,
  };
};

const lineKeyForInput = (
  booking: ListingBooking,
  existingBySlot: Map<string, string>,
): { exists: boolean; key: string } => {
  const { startAt } = dateToStartEnd(
    booking.date ?? null,
    booking.durationDays ?? 1,
  );
  const key = existingBySlot.get(`${booking.listingId}|${startAt ?? ""}`) ?? "";
  return { exists: key !== "", key };
};

export type ExistingHold = ExistingLine<BookingSlotColumns & BookingSpanRow>;

/** Map edited servicing bookings onto desired lines, matching existing slots. */
export const desiredLines = (
  input: ServicingEventInput,
  existing: ExistingHold[],
): DesiredListingLine[] => {
  const existingBySlot = new Map(
    existing.map(({ key, booking }) => [
      `${booking.listing_id}|${booking.start_at ?? ""}`,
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

/** Deterministic reference parts for a recorded service cost transfer. */
export const costReferenceParts = (input: RecordServiceCostInput) =>
  [
    KIND.serviceCost,
    input.servicingId,
    input.reference ?? "",
    input.listingId ?? BUSINESS_COST,
    input.occurredAt,
    input.amount,
  ] as const;

/** Error message thrown when a requested service event does not exist. */
export const SERVICING_NOT_FOUND = "servicing event not found";

const INVALID_COST_AMOUNT = "service cost amount must be a positive integer";
const INVALID_COST_MEMO = "service cost note cannot contain NUL characters";
const SERVICE_COST_REVISION_KIND = "service_cost_revision";

/** Outcome of recording or replaying a service cost transfer. */
export type ServiceCostReceipt = {
  readonly amount: number;
  readonly id: number;
  readonly kind: "recorded" | "replayed";
  readonly occurredAt: string;
};

/** Outcome of editing or reversing an existing service cost. */
export type CostEditResult =
  | { readonly kind: "not_found" }
  | { readonly kind: "reversed" }
  | { readonly amount: number; readonly kind: "stale" }
  | { readonly kind: "saved" };

/** Decision from comparing a requested cost target against the current state. */
export type PlannedCostAdjustment =
  | CostEditResult
  | {
      readonly delta: number;
      readonly kind: "post";
      readonly revision: number;
    };

/** Error message thrown when an idempotency key is reused with changed data. */
export const COST_REPLAY_MISMATCH =
  "A different service cost was already recorded for this request. " +
  "Reload the page and re-enter the cost.";

/** Error message for a service cost that targets a listing not held by the event. */
export const LISTING_NOT_HELD = "service cost must target a held listing";

/** Error message thrown when an edit arrives with an outdated event revision. */
export const STALE_SERVICING_EDIT = "servicing event changed concurrently";

/** Thrown when a service cost input fails domain validation. */
export class ServiceCostInputError extends namedError(
  "ServiceCostInputError",
) {}

/** Validate that a service cost amount is a positive integer in minor units. */
export const assertPositiveCostAmount = (amount: number): void => {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ServiceCostInputError(INVALID_COST_AMOUNT);
  }
};

/** Validate a new service cost amount and note before writing to the ledger. */
export const assertServiceCostInput = (
  input: Pick<RecordServiceCostInput, "amount" | "memo">,
): void => {
  assertPositiveCostAmount(input.amount);
  if (input.memo.includes("\x00")) {
    throw new ServiceCostInputError(INVALID_COST_MEMO);
  }
};

/** Deterministic reference parts for a service cost adjustment transfer. */
export const serviceCostRevisionParts = (
  costId: number,
  revision: number,
  targetAmount: number,
) => [SERVICE_COST_REVISION_KIND, costId, revision, targetAmount] as const;

/** Decide whether a service cost edit or reversal is a no-op, refused, or due to post. */
export const planServiceCostAdjustment = (
  current: { readonly amount: number; readonly revision: number },
  targetAmount: number,
  revision: number | null,
): PlannedCostAdjustment => {
  const delta = targetAmount - current.amount;
  if (delta === 0) return { kind: "saved" };
  if (current.amount === 0) return { kind: "reversed" };
  if (revision !== current.revision) {
    return { amount: current.amount, kind: "stale" };
  }
  return { delta, kind: "post", revision };
};

/** Thrown when an idempotency key is reused with different cost details. */
export class CostReplayMismatchError extends namedError(
  "CostReplayMismatchError",
) {}

/** Thrown when a service cost targets a listing the event does not hold. */
export class ListingNotHeldError extends namedError("ListingNotHeldError") {}

/** Thrown when a service event edit conflicts with a newer saved state. */
export class StaleServicingEditError extends namedError(
  "StaleServicingEditError",
) {
  constructor(readonly current: ServicingEvent) {
    super(STALE_SERVICING_EDIT);
  }
}

/** True when a cost write threw an operator-correctable refusal rather than an
 * operational fault. */
export const isServiceCostRefusal = (error: unknown): error is Error =>
  error instanceof ListingNotHeldError ||
  error instanceof CostReplayMismatchError ||
  error instanceof ServiceCostInputError;

const canonicalBookingKey = (booking: ListingBooking): string =>
  [
    booking.listingId,
    booking.date ?? "",
    booking.durationDays ?? 1,
    booking.quantity ?? 1,
  ].join(":");

/** Deterministic fingerprint of a service event's editable details and holds. */
export const servicingStateRevision = (
  event: Pick<ServicingEvent, "bookings" | "date" | "name">,
): string =>
  JSON.stringify([
    event.name,
    event.date ?? "",
    event.bookings.map(canonicalBookingKey).toSorted(),
  ]);

/** Canonical signature of stored `listing_attendees` rows for one service event. */
export const holdsSignatureFromRows = (
  rows: readonly BookingSpanRow[],
): string =>
  rows
    .map(
      (row) =>
        `${row.listing_id}:${row.start_at ?? ""}:${row.end_at ?? ""}:${row.quantity}`,
    )
    .toSorted()
    .join(",");

/** SQLite guard that aborts an edit batch if the service event or its holds
 * changed after the revision check. */
export const servicingRevisionGuardSql = (
  attendeeId: number,
  snapshot: {
    readonly holdsSignature: string;
    readonly piiBlob: string;
    readonly serviceDate: string | null;
  },
): SqlStatement => {
  const holdsSql = sql`(SELECT COALESCE(GROUP_CONCAT(entry, ','), '') FROM (
    SELECT listing_id || ':' || COALESCE(start_at, '') || ':' || COALESCE(end_at, '') || ':' || quantity AS entry
      FROM listing_attendees
     WHERE attendee_id = ${attendeeId}
     ORDER BY entry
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

/** Stored transfer and cost columns checked when replaying a cost reference. */
export type StoredCostReplay = {
  readonly amount: number;
  readonly listingId: number | null;
  readonly memo: string | null;
  readonly occurredAt: string | null;
  readonly servicingId: number | null;
  readonly transferId: number;
};

/** True when an existing transfer still belongs to the exact same live service cost. */
export const matchesStoredCostReplay = (
  stored: StoredCostReplay,
  input: Pick<
    RecordServiceCostInput,
    "amount" | "listingId" | "memo" | "servicingId"
  >,
): stored is StoredCostReplay & { readonly occurredAt: string } =>
  stored.occurredAt !== null &&
  stored.servicingId === input.servicingId &&
  stored.amount === input.amount &&
  stored.listingId === input.listingId &&
  stored.memo === input.memo;

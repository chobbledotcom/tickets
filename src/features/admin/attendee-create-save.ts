/**
 * The one save of a new attendee. The admin Add form and the admin API create
 * both run it, so a change to how a create saves lands in one place. The
 * caller parses its input into an {@link AttendeeCreate}. This applies it.
 * The attendee row, the booking lines, the ledger legs, the answers and any
 * extra work commit in one transaction. The webhooks and the activity line
 * follow.
 */

import { logActivity } from "#db/activity-log.ts";
import type {
  AttendeeInput,
  CreateAttendeeResult,
  ListingBooking,
} from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  type AttendeeCreationWork,
  creationWorkInOrder,
} from "#db/attendees/create-batch.ts";
import { answersCreationWork } from "#db/questions/attendee-answers/at-booking.ts";
import type { AttendeeAnswerSet } from "#db/questions/attendee-answers/save.ts";
import { emailPendingForAdminLines } from "#features/admin/attendees-route-helpers.ts";
import { requiredMapValue } from "#fp";
import { PENDING_NOTIFICATION } from "#shared/attendees/notification-flags.ts";
import { createdBookingEntries } from "#shared/booking-lines.ts";
import {
  apiCreateLedgerPoster,
  type CreateReceipts,
  remainingBalanceOf,
} from "#shared/checkout-complete.ts";
import type { PricedOrder } from "#shared/checkout-pricing.ts";
import { pickContactInfo } from "#shared/contact-info.ts";
import { requireValue } from "#shared/required-value.ts";
import { queueManualAddWebhooks } from "#shared/webhook/delivery.ts";
import type { Attendee, ContactInfo, ListingWithCount } from "#types";

/** One attendee create, fully parsed. */
export type AttendeeCreate = {
  /** The activity line to log once the save lands. */
  activity: string;
  /** The answers to store, or null when the caller took none. */
  answers: AttendeeAnswerSet | null;
  /** The booking lines to store. Must hold at least one line. */
  bookings: ListingBooking[];
  /** The contact fields the new attendee holds. */
  contact: ContactInfo;
  /** Work that commits in the create transaction before the ledger and answers. */
  extraWork: AttendeeCreationWork[];
  /** Every listing named by `bookings`, keyed by listing id. */
  listingsById: Map<number, ListingWithCount>;
  /** True when the booking owes its buyer email and fires listing webhooks. */
  notifications: boolean;
  /** Extra create options such as a retry token, a historical time, or
   *  pre-annotated parents. */
  options?: Pick<
    AttendeeInput,
    "created" | "orderParentsAnnotated" | "ticketToken"
  >;
  /** The gross ledger order posted in the create transaction. */
  order: PricedOrder;
  /** The payments and adjustments posted in the create transaction. */
  receipts: CreateReceipts;
  statusId: number | null;
};

type AttendeeCreateResult =
  | { ok: true; attendee: Attendee }
  | { ok: false; reason: "capacity_exceeded" | "no_lines" };

type AttendeeCreateOutcome<Recovered> =
  | AttendeeCreateResult
  | { ok: false; reason: "recovered"; recovered: Recovered };

type ConflictRecovery<Recovered> = () => Promise<Recovered | null>;

type AtomicAttempt<Recovered> =
  | { kind: "result"; result: CreateAttendeeResult }
  | { kind: "recovered"; recovered: Recovered };

/** Attempt the atomic insert, recovering from a concurrent retry conflict when
 *  `onConflict` identifies the winning booking. */
const createWithRecovery = async <Recovered>(
  input: AttendeeInput,
  work: AttendeeCreationWork,
  onConflict: ConflictRecovery<Recovered>,
): Promise<AtomicAttempt<Recovered>> => {
  try {
    return {
      kind: "result",
      result: await attendeesApi.createAttendeeAtomic(input, work),
    };
  } catch (error) {
    const recovered = await onConflict();
    if (recovered !== null) return { kind: "recovered", recovered };
    throw error;
  }
};

/** Save one parsed create. A manual add can overbook (a warning shows, the
 *  system does not block). The poster records the sale, tax, payment and
 *  adjustment legs in the same transaction. */
export async function saveAttendeeCreate(
  create: AttendeeCreate,
): Promise<AttendeeCreateResult>;
export async function saveAttendeeCreate<Recovered>(
  create: AttendeeCreate,
  onConflict: ConflictRecovery<Recovered>,
): Promise<AttendeeCreateOutcome<Recovered>>;
export async function saveAttendeeCreate<Recovered>(
  create: AttendeeCreate,
  onConflict?: ConflictRecovery<Recovered>,
): Promise<AttendeeCreateOutcome<Recovered>> {
  const [firstBooking] = create.bookings;
  if (firstBooking === undefined) {
    return { ok: false, reason: "no_lines" };
  }
  const answerWork = await answersCreationWork(
    create.answers,
    create.bookings.map(({ listingId }) => listingId),
  );
  const work = creationWorkInOrder(
    ...create.extraWork,
    apiCreateLedgerPoster(create.order, create.receipts),
    answerWork,
  );
  const emailPending = create.notifications
    ? emailPendingForAdminLines(
        create.bookings.map((booking) => ({
          fields: requiredMapValue(create.listingsById, booking.listingId)
            .fields,
          isBooked: booking.quantity !== 0,
        })),
      )
    : PENDING_NOTIFICATION.none;
  const input: AttendeeInput = {
    ...pickContactInfo(create.contact),
    allowOverbook: true,
    bookings: create.bookings,
    emailPending,
    remainingBalance: remainingBalanceOf(create.order, create.receipts),
    source: "admin",
    statusId: create.statusId,
    ...create.options,
  };
  const attempt: AtomicAttempt<Recovered> = onConflict
    ? await createWithRecovery(input, work, onConflict)
    : {
        kind: "result",
        result: await attendeesApi.createAttendeeAtomic(input, work),
      };
  if (attempt.kind === "recovered") {
    return { ok: false, reason: "recovered", recovered: attempt.recovered };
  }
  if (!attempt.result.success) {
    return { ok: false, reason: "capacity_exceeded" };
  }
  const { attendees } = attempt.result;
  const attendee = requireValue(
    attendees[0],
    "Attendee create returned no rows",
  );
  // The buyer email waits for the "Re-send notification" action, and the
  // listings' webhooks fire. An imported booking (`notifications: false`)
  // sends no webhook and owes no email.
  if (create.notifications) {
    queueManualAddWebhooks(
      createdBookingEntries(attendees, create.listingsById),
    );
  }
  await logActivity(create.activity, firstBooking.listingId, attendee.id);
  return { attendee, ok: true };
}

/** The zero-total / payments-disabled reservation: one atomic write that
 * commits the booking, its modifier stock, its ledger legs, and the buyer's
 * answers. Split from `ticket-payment.ts`, which owns the paid flow. */

import { formatAtomicError } from "#booking/form.ts";
import {
  bookingActivityStatements,
  sealBookedActivities,
} from "#db/activity-log.ts";
import type { ChildAllocation } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import type { BatchTail } from "#db/attendees/create-batch.ts";
import type { ListingAnswerMaps } from "#db/question-types.ts";
import { bookedAnswersTail } from "#db/questions/attendee-answers/at-booking.ts";
import {
  groupListingAnswerSets,
  prepareAttendeeAnswerSave,
  withLineAnswers,
} from "#db/questions/attendee-answers/save.ts";
import type { ModifierUsage } from "#features/modifiers/usage-db.ts";
import { requirePublicStatusId } from "#features/statuses/db.ts";
import { requiredMapValue } from "#fp";
import { refusedOrderItem } from "#shared/attendee-failures.ts";
import {
  bookingsForOrder,
  checkoutBookingLines,
  createdBookingEntries,
} from "#shared/booking-lines.ts";
import { bookingBatchPlan } from "#shared/checkout-complete.ts";
import type { PricedOrder } from "#shared/checkout-pricing.ts";
import type { EmailEntry } from "#shared/email.ts";
import { nowIso } from "#shared/now.ts";
import type { CheckoutItem } from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import { assessTax } from "#shared/tax/assessment.ts";
import { NO_TAX } from "#shared/tax/types.ts";
import { registeredActivityMessage } from "#shared/webhook/delivery.ts";
import type { ContactInfo, ListingWithCount } from "#types";

type FreeReservationParams = {
  /** The order's per-path checkout lines ({@link buildOrderLines}) — each
   * becomes its own booking row carrying its package and its charged amount. */
  items: CheckoutItem[];
  listings: readonly { listing: ListingWithCount }[];
  contact: ContactInfo;
  date: string | null;
  dayCount?: number | undefined;
  paidByItem?: Map<CheckoutItem, number> | undefined;
  remainingBalance?: number | undefined;
  /** Modifier stock to consume in the create transaction. Amounts are zeroed when
   *  payments are disabled — stock is still capped, nothing is charged. */
  modifierUsages: ModifierUsage[];
  /** Priced order to post to the ledger. Null skips it when payments are
   *  disabled, so there is no money to record. Lets a zero-total free
   *  booking record the same sale, discount, and balance legs as a paid one. */
  ledgerOrder: PricedOrder | null;
  /** Per-(child, parent) allocations from the fold. When present,
   * `createFreeReservation` expands each child booking into one row per
   * allocation. It writes one summed row otherwise. Each row keeps its real
   * `parentListingId`. Absent for legacy/no-parent orders. */
  allocations?: ChildAllocation[] | undefined;
  /** The submission's per-listing answers, keyed by `String(listing.id)`.
   * When present they are saved inside the same atomic boundary as the
   * booking, so a failing answers write rolls the reservation back. */
  listingAnswers?: ListingAnswerMaps;
};

type FreeReservationResult =
  | { success: true; token: string; entries: EmailEntry[] }
  | { success: false; error: string };

/** User-facing message when a chosen extra sells out during a zero-total
 * completion. No provider is involved, so the payment wording does not apply. */
const MODIFIER_SOLD_OUT_MESSAGE =
  "An extra you selected sold out while you were checking out. Please try again.";

/** A zero priced order for free bookings that consume modifier stock when
 *  payments are disabled. It has no lines, so mapBooking emits no legs while
 *  modifier stock is still consumed. */
const EMPTY_PRICED_ORDER: PricedOrder = {
  extras: [],
  lines: [],
  modifierApplications: [],
  tax: assessTax({ lines: [], modifiers: [] }, NO_TAX),
  total: 0,
};

export const createFreeReservation = async ({
  items,
  listings,
  contact,
  date,
  dayCount = 1,
  paidByItem,
  remainingBalance = 0,
  modifierUsages,
  ledgerOrder,
  allocations,
  listingAnswers,
}: FreeReservationParams): Promise<FreeReservationResult> => {
  const listingById = new Map(
    listings.map((info) => [info.listing.id, info.listing]),
  );
  const finalBookings = bookingsForOrder(
    { allocations, date, dayCount },
    checkoutBookingLines(items, listingById, paidByItem),
  );
  // Answers ride the same atomic boundary as the booking. One submission
  // creates one attendee, so every line's answers reduce to one set keyed by
  // a token placeholder. Free text is encrypted before the boundary opens.
  const answersTail =
    listingAnswers === undefined
      ? undefined
      : bookedAnswersTail(
          await prepareAttendeeAnswerSave(
            withLineAnswers(
              groupListingAnswerSets(
                finalBookings.map((booking) => ({
                  attendee: { id: 0 },
                  listing: { id: booking.listingId },
                })),
                listingAnswers.answerIds,
                listingAnswers.textAnswers,
              ),
              0,
              listingAnswers.lineTextAnswers,
            ),
          ),
          finalBookings.map((booking) => booking.listingId),
        );
  // Registration activity lines ride the boundary too. A failed activity write
  // rolls the booking back instead of leaving a booking without its record.
  // Lines are sealed before the boundary opens and resolve via ticket token.
  const sealedActivities = await sealBookedActivities(
    finalBookings.map((booking) => {
      const listing = requiredMapValue(listingById, booking.listingId);
      return {
        listing,
        message: registeredActivityMessage(listing.name),
      };
    }),
  );
  const ride: BatchTail = (tokenIndex) => [
    ...(answersTail === undefined ? [] : answersTail(tokenIndex)),
    ...bookingActivityStatements(sealedActivities, tokenIndex),
  ];
  // When legs post or stock is consumed, commit the booking, modifier stock,
  // and sale legs as one batch. The event id is fresh and independent of the
  // attendee id. A sold-out modifier rolls the whole batch back. A plain
  // booking with neither legs nor stock uses createAttendeeAtomic directly.
  const statusId = await requirePublicStatusId();
  const input = {
    ...contact,
    bookings: finalBookings,
    remainingBalance,
    statusId,
  };
  const result =
    ledgerOrder !== null || modifierUsages.length > 0
      ? await attendeesApi.createBookingAtomic(
          input,
          await bookingBatchPlan(modifierUsages, {
            eventId: crypto.randomUUID(),
            occurredAt: nowIso(),
            pricedOrder: ledgerOrder ?? EMPTY_PRICED_ORDER,
          }),
          ride,
        )
      : await attendeesApi.createAttendeeAtomic(input, undefined, ride);
  if (result === "sold-out") {
    return { error: MODIFIER_SOLD_OUT_MESSAGE, success: false };
  }

  if (!result.success) {
    const namedItem = refusedOrderItem(
      items,
      (item) => item.listingId,
      result.listingIds,
    );
    return {
      error: formatAtomicError(result.reason, namedItem.name),
      success: false,
    };
  }
  const { attendees } = result;
  const entries = createdBookingEntries(attendees, listingById);
  return {
    entries,
    success: true,
    token: requireValue(attendees[0], "Reservation created no attendee")
      .ticket_token,
  };
};

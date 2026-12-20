/**
 * The keep-and-refund paths of the payment machine. When a signed-by-us payment
 * cannot be honoured, we never drop the customer. That covers price changes,
 * deleted listings, sold-out extras, full events, or post-charge errors. We
 * store a quantity-0 placeholder, refund the payment, record the cash
 * round-trip in the ledger, and flag the attendee with a plain-language note.
 * A balance session settles the existing attendee instead of creating one.
 */

import type { ResultSet } from "@libsql/client";
import { attendeesApi } from "#db/attendees/api.ts";
import { settleAttendeeBalance } from "#db/attendees/balance.ts";
import { attendeePaymentProvenance } from "#db/attendees/payment-provenance.ts";

import { prepareClaimedAttendeePaymentAnchor } from "#db/payment-anchor/attendee.ts";
import { balanceFinalizeStatements } from "#db/payment-finalize.ts";
import { paymentReferenceIndex } from "#db/payment-reference-store.ts";
import {
  type PreparedSessionFailure,
  prepareSessionFailure,
} from "#db/processed-payments.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  type PlaceholderRefund,
  placeholderRefund,
  type RefundAlert,
  type RefundCode,
} from "#payment/placeholder-refund.ts";
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";
import { PaymentReconciliationError } from "#payment/reconciliation-error.ts";
import { paidPaymentReferenceOf } from "#payment/validated-session.ts";
import {
  type AttendeeBaseFields,
  attendeeBaseFields,
  bookingSlot,
  type HonourResult,
  sessionSuccess,
} from "#routes/api/payment-processing/create.ts";
import { businessTime } from "#routes/api/payment-processing/metadata.ts";
import type { ValidatedItem } from "#routes/api/payment-processing/package-pricing.ts";
import {
  finishPlaceholderRefund,
  storedPlaceholderOutcome,
} from "#routes/api/payment-processing/placeholder-resume.ts";
import {
  prepareSessionRefundAuthority,
  refundAndFail,
} from "#routes/api/payment-processing/refunds.ts";
import type {
  PaymentFailureResult,
  PaymentResult,
} from "#routes/api/webhook-types.ts";
import { bookingDateFields } from "#shared/booking-date-fields.ts";
import type { BookingIntent, BookingItem } from "#shared/booking-intent.ts";
import { ErrorCode, type ErrorCodeType } from "#shared/logger.ts";
import { sendNtfyError } from "#shared/ntfy.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import { addPendingWork } from "#shared/pending-work.ts";
import { requireValue } from "#shared/required-value.ts";
import { withSubscriptionPlan } from "#shared/subscriptions/booking-plan.ts";
import { NO_TAX } from "#shared/tax/types.ts";

/** User-facing message when the outstanding balance changed mid-payment. */
const BALANCE_CHANGED_MESSAGE =
  "The outstanding balance for this order changed while you were paying.";

const REFUND_ALERT_CODES: Record<RefundAlert, ErrorCodeType> = {
  payment_session: ErrorCode.PAYMENT_SESSION,
  webhook_price_signature: ErrorCode.WEBHOOK_PRICE_SIGNATURE,
};

/**
 * Quantity-0, money-free booking lines for a stored-but-refunded placeholder.
 * Each validated item keeps its current date range so the ghost sits on the
 * right day. Each line also keeps its package path so a listing booked through
 * two paths keeps two distinct slots. Identical slots fail as duplicates and
 * crash store-and-refund.
 */
export const placeholderBookings = (
  validatedItems: ValidatedItem[],
  intent: BookingIntent,
) =>
  validatedItems.map(({ item, listing }) => ({
    ...bookingSlot(item),
    pricePaid: 0,
    quantity: 0,
    ...bookingDateFields(listing, intent.date, intent.dayCount),
  }));

/**
 * Quantity-0 ghost rows for a deleted listing, with no date fields because the
 * listing row is gone. Built per signed line so a deleted line keeps its
 * package path instead of collapsing onto the first listing.
 */
export const datelessGhostBookings = (items: readonly BookingItem[]) =>
  items.map((item) => ({ ...bookingSlot(item), pricePaid: 0, quantity: 0 }));

type PlaceholderBookings = Parameters<
  typeof attendeesApi.createAttendeeAtomic
>[0]["bookings"];

/**
 * Settle a reserved attendee's balance instead of creating a new attendee.
 *
 * The settle clears the balance only if the live `remaining_balance` still
 * equals the amount this checkout was created for. A balance the owner edited,
 * or one a stale checkout already settled, cannot be cleared for the wrong
 * figure.
 *
 * The session finalizes in the same transaction. A crash between settle and
 * finalize cannot leave a paid-but-unfinalized row for a stale replay to
 * refund.
 */
export const settleBalanceSession = async (
  sessionId: string,
  session: ValidatedPaymentSession,
  intent: BookingIntent,
): Promise<PaymentResult> => {
  const attendeeId = intent.balanceAttendeeId as number;
  // A balance checkout is always a single synthetic line whose price is the
  // outstanding balance it was created to clear (proof-bound: see handleBalancePost).
  const expectedAmount = intent.items[0].p;
  const listingId = intent.items[0].e;

  // settleAttendeeBalance posts the balance payment, guarded on the ledger
  // balance, to zero what the attendee owes. It keys the write to this session
  // so a webhook retry is a no-op. Here we only finalize the payment session
  // atomically with the settle.
  const settled = await settleAttendeeBalance(
    attendeeId,
    expectedAmount,
    { id: sessionId, occurredAt: businessTime(session) },
    await balanceFinalizeStatements(
      sessionId,
      attendeeId,
      expectedAmount,
      paidPaymentReferenceOf(session),
    ),
  );
  if (!settled.settled) {
    return refundAndFail(
      session,
      BALANCE_CHANGED_MESSAGE,
      listingId,
      409,
      `Balance not settled (${settled.reason}) for attendee ${attendeeId}; paid ${session.amountTotal}`,
    );
  }

  // Settle and finalize already committed atomically above. The listing can be
  // deleted by now, so the redirect resolves it lazily for its thank-you link.
  // Carry only its id here.
  return sessionSuccess(listingId);
};

/** The claimed anchor a stored placeholder hands back for its follow-up
 * money work. */
type ClaimedPlaceholderAnchor = Awaited<
  ReturnType<
    Awaited<
      ReturnType<typeof prepareClaimedAttendeePaymentAnchor>
    >["forAttendee"]
  >
>;

/**
 * Store the quantity-0 ghost with its claimed anchor, provenance, terminal
 * outcome, and any extra statement, in one transaction. A quantity-0
 * overbook insert has no capacity gate and consumes no modifier stock, so
 * it always writes the row — trust it. If PII cannot encrypt, the whole
 * system is broken. We do not defend against that. The caller does its
 * money work afterwards and then settles the anchor's born claim.
 */
export const storeClaimedPlaceholder = async (config: {
  readonly bookings: PlaceholderBookings;
  readonly extra?: {
    readonly require: (result: ResultSet) => void;
    readonly statement: SqlStatement;
  };
  readonly fields: AttendeeBaseFields;
  readonly paymentReference: TaggedPaymentReference;
  readonly sessionFailure: PreparedSessionFailure;
  readonly sessionId: string;
  /** Set when the money already came back before this store, so the row is
   * born saying the books have not caught up yet. */
  readonly unrecordedAt?: string;
}): Promise<{
  readonly attendeeId: number;
  readonly claimedAnchor: ClaimedPlaceholderAnchor;
}> => {
  const paymentAnchor = await prepareClaimedAttendeePaymentAnchor(
    config.paymentReference,
    config.unrecordedAt,
  );
  const anchorWritten = Promise.withResolvers<{
    readonly attendeeId: number;
    readonly claimedAnchor: ClaimedPlaceholderAnchor;
  }>();
  const stored = await attendeesApi.createAttendeeAtomic(
    { ...config.fields, allowOverbook: true, bookings: config.bookings },
    async (tx, attendeeId) => {
      const claimedAnchor = await paymentAnchor.forAttendee(attendeeId);
      const results = await tx.batch([
        claimedAnchor.statement,
        attendeePaymentProvenance.statement(claimedAnchor.sessionId),
        ...(config.extra === undefined ? [] : [config.extra.statement]),
        config.sessionFailure.statement,
      ]);
      // Positional results, named at the boundary: the anchor write comes
      // first, then provenance, the optional extra, and the terminal last.
      attendeePaymentProvenance.require(
        requireValue(
          results[1],
          "Placeholder provenance write returned no result",
        ),
        claimedAnchor.sessionId,
      );
      if (config.extra !== undefined) {
        config.extra.require(
          requireValue(
            results[2],
            "Placeholder extra write returned no result",
          ),
        );
      }
      const terminalized = requireValue(
        results[results.length - 1],
        "Placeholder terminal write returned no result",
      );
      if (terminalized.rowsAffected !== 1) {
        throw new PaymentReconciliationError(
          `Payment session lost its reservation before placeholder creation: ${config.sessionId}`,
        );
      }
      anchorWritten.resolve({ attendeeId, claimedAnchor });
    },
  );
  // The overbook-tolerant store must not refuse. A refusal here means the
  // atomic callback never ran, so waiting on it will hang forever.
  if (!stored.success) {
    throw new PaymentReconciliationError(
      `Placeholder store was refused (${stored.reason}) for session ${config.sessionId}`,
    );
  }
  return await anchorWritten.promise;
};

/**
 * Keep a signed-by-us booking we cannot honour, rather than drop it into limbo.
 *
 * The placeholder is overbook-tolerant, so capacity or a since-deleted listing
 * can never downgrade the store into a drop. Its ledger legs are a `payment`
 * plus a `refund_cash` with NO `sale`, so it recognises no revenue and its
 * projected price_paid stays 0.
 *
 * A retry must resume the stored claim, never recreate the booking. Subscription
 * cancellation remains retryable until Stripe confirms it ended. An unreturned
 * refund after that remains a terminal, operator-resolved money outcome.
 */
export const storeRefundedBooking = async (
  session: ValidatedPaymentSession,
  intent: BookingIntent,
  bookings: PlaceholderBookings,
  spec: PlaceholderRefund,
  publicStatusId: number,
): Promise<PaymentFailureResult> => {
  if (spec.alert) addPendingWork(sendNtfyError(REFUND_ALERT_CODES[spec.alert]));
  const { listingId } = requireValue(
    bookings[0],
    "Refund placeholder has no bookings",
  );
  const paymentReference = paidPaymentReferenceOf(session);
  const [sessionFailure, refundAuthority] = await Promise.all([
    prepareSessionFailure(session.id, storedPlaceholderOutcome(spec, false)),
    prepareSessionRefundAuthority(session),
  ]);
  const { attendeeId, claimedAnchor } = await storeClaimedPlaceholder({
    bookings: withSubscriptionPlan(
      bookings,
      session.subscription,
      intent.taxPolicy ?? NO_TAX,
    ),
    extra: {
      require: (result) => refundAuthority.requireResult(result),
      statement: refundAuthority.statement,
    },
    fields: attendeeBaseFields(
      session.paymentReference,
      intent,
      publicStatusId,
    ),
    paymentReference,
    sessionFailure,
    sessionId: session.id,
  });
  // The durable failure and held claim resume this tail after a crash. A
  // subscription that Stripe has not ended throws before any refund or ack.
  return finishPlaceholderRefund(session, {
    attendeeId,
    listingId,
    occurredAt: businessTime(session),
    referenceIndexes: [await paymentReferenceIndex(paymentReference)],
    sessionId: session.id,
    settlement: claimedAnchor.settlement,
    spec,
  });
};

/** The refund reason code for each way a booking we tried can fail. */
const FAILURE_REFUND_CODES: Record<
  Extract<HonourResult, { ok: false }>["reason"],
  RefundCode
> = {
  capacity_exceeded: "capacity_full",
  sold_out: "sold_out",
  unexpected_error: "unexpected_error",
};

export const specForFailure = (
  failure: Extract<HonourResult, { ok: false }>,
): PlaceholderRefund =>
  placeholderRefund(FAILURE_REFUND_CODES[failure.reason])(failure.detail);

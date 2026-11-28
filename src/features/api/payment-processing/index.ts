/**
 * Shared paid-payment state machine: validate, reserve, process, then record
 * the outcome. A valid payment becomes an atomically finalized ticket or
 * balance settlement. Expected booking failures become terminal stored
 * refunds.
 *
 * An uncertain ticket create is resolved from primary payment and token state.
 * HTTP redirect and webhook handling lives in `webhooks.ts`.
 */

import { generateTicketToken } from "#crypto/utils.ts";
import { balanceEventGroup } from "#db/attendees/balance.ts";
import { dropCheckoutAnswers } from "#db/checkout-pending-answers.ts";
import {
  finalizeSessionIfUnresolved,
  markSessionFailed,
  type ProcessedPayment,
  readSessionPaymentOrNull,
  releaseReservation,
  reserveSession,
  rowHolding,
} from "#db/processed-payments.ts";
import { readExists } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { forgetSquareLinkEnd } from "#db/square-link-ends.ts";
import { t } from "#i18n";
import { placeholderRefund } from "#payment/placeholder-refund.ts";
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";
import { sessionAnswerOf } from "#payment/row-state.ts";
import { paymentReferenceOf } from "#payment/validated-session.ts";
import { completePaidBooking } from "#routes/api/payment-processing/completion.ts";
import {
  alreadyProcessedResult,
  createAttendeeForSession,
  sessionSuccess,
} from "#routes/api/payment-processing/create.ts";
import { validateAllItems } from "#routes/api/payment-processing/items.ts";
import { resumePlaceholderSession } from "#routes/api/payment-processing/placeholder-resume.ts";
import {
  checkoutIntentForSession,
  paidPricingRefund,
} from "#routes/api/payment-processing/pricing.ts";
import { recoverOrRefundUnexpectedCreate } from "#routes/api/payment-processing/recovery.ts";
import {
  chargeMismatchSpec,
  deletedListingSpec,
  refuseMismatch,
} from "#routes/api/payment-processing/refunds.ts";
import { keepOrderReceipt } from "#routes/api/payment-processing/settled-order.ts";
import { loadPaidOrderSnapshot } from "#routes/api/payment-processing/snapshot/io.ts";
import {
  datelessGhostBookings,
  placeholderBookings,
  settleBalanceSession,
  specForFailure,
  storeRefundedBooking,
} from "#routes/api/payment-processing/store-refund.ts";
import type {
  PaymentFailureResult,
  PaymentResult,
  ValidatedSession,
} from "#routes/api/webhook-types.ts";
import { type PricedOrder, priceCheckout } from "#shared/checkout-pricing.ts";
import { logDebug } from "#shared/logger.ts";
import type { BookingLedgerDisposition } from "#shared/session-ledger.ts";

/** The shared shape of the two-phase session processors: reserve/process a paid
 * session by id, given its validated data, and resolve to a {@link
 * PaymentResult}. */
type SessionProcessor = (
  sessionId: string,
  data: ValidatedSession,
) => Promise<PaymentResult>;

/** Handle the "already reserved" branch of reserveSession */
const handleReservationConflict = async (
  data: ValidatedSession,
  existing: ProcessedPayment,
): Promise<PaymentResult> => {
  const holding = await rowHolding(existing);
  if (holding.kind === "booked") {
    return alreadyProcessedResult(data.intent.items[0]!.e, {
      ...existing,
      attendeeId: holding.attendeeId,
    });
  }
  // A recorded terminal failure replays the same handled outcome (refund
  // already issued, sold out, price changed). It re-validates nothing and
  // re-refunds nothing. failure_data is encrypted, so this read is async.
  if (holding.kind === "handled") {
    // A completion marker says the placeholder can still owe money records:
    // finish them before answering, so a crashed first delivery cannot park
    // the books. Unmarked failures replay with no extra reads.
    const resumed = await resumePlaceholderSession(
      data.session,
      () => data.intent.items[0]!.e,
      holding.failure,
    );
    if (resumed) return resumed;
    return { ...sessionAnswerOf(holding.failure), success: false };
  }
  // Otherwise reserved but not finalized — another request is mid-flight.
  return {
    error: "Payment is being processed. Please wait a moment and refresh.",
    status: 409,
    success: false,
  };
};

/**
 * Replay a payment session the ledger already records as resolved to
 * `attendeeId`. Heal the fresh reservation at that attendee — token-safely, so
 * a racing delivery's finalized tokens survive (see {@link
 * finalizeSessionIfUnresolved}) — and return success. NEVER refunds: the money
 * is already in the ledger against this attendee. Tokens come back empty, so
 * the redirect renders directly from the attendee. Shared by the
 * booking-replay and balance-replay preflights.
 */
const replaySuccess = async (
  sessionId: string,
  attendeeId: number,
  listingId: number,
  paymentReference: TaggedPaymentReference | null,
): Promise<PaymentResult> => {
  await finalizeSessionIfUnresolved(sessionId, attendeeId, paymentReference);
  logDebug("Payment", `Replayed already-ledgered session ${sessionId}`);
  return sessionSuccess(attendeeId, listingId);
};

/**
 * Acknowledge a session the ledger already accounts for but whose booking is
 * gone. An operator deleted the attendee (its sale/payment legs remain), or it
 * was a refunded quantity-0 placeholder. The money is already recorded, so we
 * neither refund again nor recreate the booking. The outcome is terminal and
 * handled: 200, so the webhook acks it and the redirect shows it as
 * processed. The orphaned ledger rows stay for the operator to reconcile.
 */
const alreadyHandledSession = (
  sessionId: string,
  listingId: number,
): PaymentFailureResult => ({
  detail: `Ledger already records session ${sessionId} with no live booking (listing ${listingId})`,
  error: "This payment has already been processed.",
  status: 200,
  success: false,
});

/**
 * The booking-session ledger preflight: the durable ledger — not the prunable
 * processed_payments row — is the source of truth for "already honoured".
 * Before validating, pricing, or refunding, resolve what it already records.
 * Returns the replay outcome for a session it saw: a live booking replays
 * as success, and an orphaned one is acknowledged. Null means the session was
 * never recorded, so process it fresh. The single guard that stops a late
 * replay from refunding a live ticket through the deleted-listing,
 * price-change, inactive-listing, or capacity refund paths below. A late
 * replay follows the pruning of the idempotency row or its loss to a
 * stale-reservation cleanup.
 */
const replaySessionFromLedger = async (
  sessionId: string,
  listingId: number,
  paymentReference: TaggedPaymentReference | null,
  disposition: BookingLedgerDisposition,
): Promise<PaymentResult | null> => {
  switch (disposition.status) {
    case "unrecorded":
      return null;
    case "booked":
      return replaySuccess(
        sessionId,
        disposition.attendeeId,
        listingId,
        paymentReference,
      );
    case "orphaned":
      return alreadyHandledSession(sessionId, listingId);
  }
};

const processNewBookingSession = async (
  sessionId: string,
  data: ValidatedSession,
  signedListingId: number,
): Promise<PaymentResult> => {
  const { session, intent, verdict } = data;
  const snapshot = await loadPaidOrderSnapshot(sessionId, intent);

  // Preflight: the durable ledger is the source of truth for "already honoured".
  // Replay a session the ledger already records BEFORE any validation, pricing,
  // or refund path runs below. A late delivery (after the prunable idempotency
  // row is gone) then never refunds a live ticket through the deleted-listing,
  // price-change, inactive-listing, or capacity paths. It never double-books
  // the ticket either.
  const replay = await replaySessionFromLedger(
    sessionId,
    signedListingId,
    paymentReferenceOf(session),
    snapshot.ledger,
  );
  if (replay) return replay;

  // Phase 2: Validate listings.
  const validated = await validateAllItems(session, intent, snapshot);
  if ("success" in validated) {
    // A trusted session (we signed it) whose listing was deleted between checkout
    // and payment. The listing_attendees table has no FK to listings, so we still
    // keep a quantity-0 ghost per SIGNED LINE. The deleted listing can sit
    // anywhere in a multi-item cart. The operator record must name every line,
    // with its package path, rather than collapse onto the first item's listing.
    // Ghosts are dateless: the deleted line's listing row is gone, so there is
    // nothing to derive date fields from. A foreign instance's 404 (signed by
    // someone else) never reaches here.
    if (validated.status === 404 || session.subscription !== undefined) {
      return storeRefundedBooking(
        session,
        intent,
        datelessGhostBookings(intent.items),
        validated.status === 404
          ? deletedListingSpec(session)
          : placeholderRefund("unexpected_error")(validated.error),
        snapshot.publicStatusId,
      );
    }
    return validated;
  }
  const validatedItems = validated.items;

  // Resolve the applied modifiers once (re-fetched by id from the database).
  // Both the price re-derivation and the stock consumption use the same specs.
  // Every trigger — automatic, code, opt-in add-on, and answer — rides the
  // same metadata refs and is re-fetched by id here. The visit gate is
  // re-checked and the amount re-derived, so a tampered checkout cannot dodge
  // a surcharge.
  const modifierSpecs = snapshot.modifierSpecs;
  const pricingIntent = checkoutIntentForSession(
    intent,
    validatedItems,
    modifierSpecs,
  );
  const pricedOrder: PricedOrder = priceCheckout(pricingIntent);
  const placeholders = placeholderBookings(validatedItems, intent);

  // A signed-by-us payment we already know we cannot honour at the charged
  // amount. The provider charged a different total, or a
  // listing/modifier/answer price was edited between checkout and now. Keep it
  // as a quantity-0 placeholder and refund, never drop it.
  const knownRefund =
    verdict.verdict === "mismatch"
      ? chargeMismatchSpec(session, verdict.agreed)
      : paidPricingRefund(validatedItems, pricedOrder, verdict.agreed);
  if (knownRefund) {
    return storeRefundedBooking(
      session,
      intent,
      placeholders,
      knownRefund,
      snapshot.publicStatusId,
    );
  }

  // Otherwise try to honour it at the charged price. Expected refusal keeps a
  // quantity-0 placeholder. An uncertain atomic result is checked on the
  // primary and answered from committed state. A rolled-back batch answers
  // 503 so the provider redelivers and the whole booking is tried again.
  const ticketToken = generateTicketToken();
  const codeSpecs = modifierSpecs.filter((spec) => spec.trigger === "code");
  const honoured = await createAttendeeForSession(
    session,
    intent,
    validatedItems,
    pricingIntent,
    pricedOrder,
    ticketToken,
    snapshot.publicStatusId,
    snapshot.parentsByChildId,
    codeSpecs,
  );
  if (honoured.ok === null) {
    return recoverOrRefundUnexpectedCreate({
      error: honoured.error,
      freeTexts: honoured.freeTexts,
      intent,
      listingId: signedListingId,
      session,
      ticketToken,
      validatedItems,
    });
  }
  if (!honoured.ok) {
    return storeRefundedBooking(
      session,
      intent,
      placeholders,
      specForFailure(honoured),
      snapshot.publicStatusId,
    );
  }

  // Success: a real ticket, finalized atomically in the creation transaction
  // together with its answers and activity lines. Only the external sends
  // ride after the batch.
  const createdEntries = honoured.entries;
  const firstAttendee = createdEntries[0]!;
  return completePaidBooking(
    createdEntries,
    intent,
    [firstAttendee.attendee.ticket_token],
    snapshot.notificationPackages,
    honoured.freeTexts,
  );
};

/**
 * Process a session we have just reserved (holding the lock). A signed session
 * either becomes a real ticket or is kept as a quantity-0 placeholder and
 * refunded, so a paid customer is never dropped. The refund covers ANY reason
 * we cannot honour the charge. Examples: a mismatch, a mid-checkout price
 * edit, a sold-out extra, a full event, a since-deleted listing, or an
 * unexpected error. A failure that has not yet sent its refund carries
 * `refunded: false` and stays retryable. Every other failure is a handled
 * terminal outcome. The caller records those through processPaymentSession,
 * so a later redirect/webhook replays the same result instead of re-running
 * refunds or stalling behind the idempotency lock.
 */
const processReservedSession: SessionProcessor = async (sessionId, data) => {
  const { session, intent, verdict } = data;
  const signedListingId = intent.items[0]!.e;
  if (intent.balanceAttendeeId) {
    // A balance session whose payment leg is already in the ledger is a replay
    // even if its idempotency row was pruned or lost. Settling it again finds
    // nothing owed and refunds a balance that is already paid.
    // The transfers ledger is the durable record of what happened (unlike the
    // prunable processed_payments row), so one leg here means a replay.
    const alreadySettled = await readExists(
      from(tables.transfers).where({
        eventGroup: await balanceEventGroup(sessionId),
      }),
    );
    if (alreadySettled) {
      return replaySuccess(
        sessionId,
        intent.balanceAttendeeId,
        signedListingId,
        paymentReferenceOf(session),
      );
    }
    if (verdict.verdict === "mismatch") {
      return refuseMismatch(session, verdict.agreed, signedListingId);
    }
    return settleBalanceSession(sessionId, session, intent);
  }
  return processNewBookingSession(sessionId, data, signedListingId);
};

/** If the payment row is removed after classification, retry the read.
 * Do not create a reservation for an order that cannot book. */
const replayReceipt: SessionProcessor = async (sessionId, data) => {
  const existing = await readSessionPaymentOrNull(sessionId);
  if (existing === null) {
    return {
      error: t("payment.error.verification_failed"),
      status: 503,
      success: false,
    };
  }
  return handleReservationConflict(data, existing);
};

const processOrder: SessionProcessor = async (sessionId, data) => {
  const reservation = await reserveSession(sessionId);
  return reservation.reserved
    ? processFreshSession(sessionId, data)
    : handleReservationConflict(data, reservation.existing);
};

export const processPaymentSession: SessionProcessor = async (
  sessionId,
  data,
) => {
  const process = data.receipt ? replayReceipt : processOrder;
  const result = await process(sessionId, data);
  // One rule decides on both paths whether the session is settled. A replay
  // of a settled session writes the receipt too, so a receipt write that the
  // first delivery lost is repaired by the next one.
  if (settlesSession(result)) {
    if (!data.receipt) await keepOrderReceipt(data);
    // A final outcome with no booking leaves no create batch to take the
    // staged answers back, so they go here. A retryable one keeps them.
    if (!result.success) await dropCheckoutAnswers(sessionId);
  }
  return result;
};

/** A transient lock, not a money answer: another delivery holds the session
 * and nobody decided anything yet. */
export const isHeldResult = (result: PaymentResult): boolean =>
  !result.success && result.status === 409 && result.refunded === undefined;

/** Whether a result is the session's final answer: a booking or a handled
 * outcome. A refund that did not go through stays retryable, and a held
 * answer belongs to another delivery. */
export const settlesSession = (result: PaymentResult): boolean =>
  result.success ||
  (result.status !== 503 && result.refunded !== false && !isHeldResult(result));

/** Process a session this delivery has just reserved, and record or release
 * its reservation by the outcome. */
const processFreshSession: SessionProcessor = async (sessionId, data) => {
  // A Square link dies with its first payment, so its end row goes now. The
  // write is conditional on `pending`, so a row the expiry task already claimed
  // stays with the task. Its own delete refusal names the paid order.
  if (data.session.provider === "square") {
    await forgetSquareLinkEnd(sessionId);
  }
  const result = await processReservedSession(sessionId, data);

  // Keep a failed refund callback retryable. The durable refund authority, not
  // this short booking reservation, decides whether a later delivery can send,
  // observe, or wait for the owner. Releasing the reservation therefore cannot
  // create a second send.
  if (!result.success && result.refunded === false) {
    await releaseReservation(sessionId);
    return result;
  }

  // Otherwise record a handled failure as the session's terminal outcome. A
  // later redirect/webhook for the same paid session then replays it (same
  // message and refund status) instead of re-refunding or stalling behind the
  // lock. The transient "another request is processing" conflict returns above
  // and never reaches here, so it stays retryable too.
  if (!result.success) {
    await markSessionFailed(sessionId, {
      error: result.error,
      refunded: result.refunded,
      status: result.status,
    });
  }
  return result;
};

/**
 * Format error message based on refund status
 */
export const formatPaymentError = (result: PaymentFailureResult): string => {
  if (result.refunded === true) {
    return `${result.error} ${t("payment.failure.refunded")}`;
  }
  if (result.refunded === false) {
    return `${result.error} ${t("payment.failure.contact_support")}`;
  }
  return result.error;
};

/**
 * Finish a stored placeholder's refund and money records, on the first delivery
 * and on any later one.
 *
 * Everything after the atomic store is a tail of idempotent steps. This module
 * owns that tail once. A redelivery rebuilds the same work from durable rows
 * and runs it again from wherever a crash stopped it.
 */

import { createSystemNote } from "#db/notes/queries.ts";
import { attendeeNotes } from "#db/notes/target.ts";
import {
  type AnchorRowWork,
  loadAnchorRowWork,
} from "#db/payment-anchor/held-work.ts";
import {
  type PaymentRowRecord,
  paymentRowsWith,
  type RowSettlement,
  settleAttendeeRows,
} from "#db/payment-claim.ts";
import { paymentReferenceIndex } from "#db/payment-reference-store.ts";
import { advanceSessionFailure } from "#db/processed-payments.ts";
import { sortStrings, unique } from "#fp";
import {
  type PlaceholderRefund,
  placeholderRefund,
  placeholderRefundNote,
} from "#payment/placeholder-refund.ts";
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";
import {
  type RefundClaim,
  type StoredPaymentFailure,
  sessionAnswerOf,
} from "#payment/row-state.ts";
import { paidPaymentReferenceOf } from "#payment/validated-session.ts";
import { businessTime } from "#routes/api/payment-processing/metadata.ts";
import {
  completePlaceholderMoney,
  type PlaceholderMoneyTarget,
} from "#routes/api/payment-processing/placeholder-completion.ts";
import {
  providerRefundReturned,
  requestSessionRefund,
} from "#routes/api/payment-processing/refunds.ts";
import type { PaymentFailureResult } from "#routes/api/webhook-types.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import { recordPlaceholderRefund } from "#shared/refund-ledger/placeholder.ts";
import { endFailedCheckoutSubscription } from "#shared/subscriptions/cancellation.ts";

/**
 * User-facing message when a signed-by-us payment cannot be honoured (price
 * changed, charge mismatch, sold out, or an unexpected error). The booking
 * is kept. The refund clause is appended by formatPaymentError (or the
 * refund-pending suffix below), so this covers "we saved your
 * details".
 */
const BOOKING_SAVED_MESSAGE =
  "We couldn't complete your booking, so we've saved your details and a member of our team can help you rebook.";

export interface PlaceholderFailureResult extends PaymentFailureResult {
  readonly status: 200;
}

export const placeholderFailure = (
  spec: PlaceholderRefund,
  refunded: boolean,
): PlaceholderFailureResult => ({
  detail: spec.detail,
  error: refunded
    ? BOOKING_SAVED_MESSAGE
    : `${BOOKING_SAVED_MESSAGE} Your refund is being arranged — please contact us if it does not arrive.`,
  ...(refunded ? { refunded: true } : {}),
  status: 200,
  success: false,
});

/** The stored form of a placeholder outcome: the replayed answer plus the
 * marker naming the refund reason. A later delivery can then finish and label
 * the money records exactly as the first one does. */
export const storedPlaceholderOutcome = (
  spec: PlaceholderRefund,
  refunded: boolean,
): StoredPaymentFailure => ({
  completion: { code: spec.code },
  ...sessionAnswerOf(placeholderFailure(spec, refunded)),
});

/** Rebuild the exact settlement a stored claim's holder uses, so
 * the release matches the fence a crashed run left on the row. */
export const settlementForHeldClaim = (
  sessionId: string,
  claim: RefundClaim,
): RowSettlement => ({
  commandId: claim.commandId,
  heldSince: claim.writtenAt,
  rows: new Map([[sessionId, { claim: "release", phase: claim.phase }]]),
});

/** One name per attendee-and-charges pair, so every run that reaches the
 * unreturned note writes the same name and only the first insert lands. */
const unreturnedNoteKey = (work: PlaceholderMoneyTarget): string =>
  JSON.stringify([
    work.attendeeId,
    sortStrings(unique([...work.referenceIndexes])),
  ]);

/** The refund did not come back. Land the payment leg so the books show the
 * money in, tell the operator once, and let go of the row. The refund itself
 * stays with the durable authority's recovery routes. */
const recordUnreturnedRefund = async (
  session: ValidatedPaymentSession,
  work: PlaceholderMoneyTarget,
): Promise<void> => {
  await recordPlaceholderRefund(
    {
      amount: session.amountTotal,
      attendeeId: work.attendeeId,
      eventId: work.sessionId,
      listingId: work.listingId,
      occurredAt: work.occurredAt,
    },
    work.spec.code,
    false,
  );
  logError({
    code: ErrorCode.PAYMENT_REFUND,
    detail: `Stored-but-unrefunded booking ${work.attendeeId} (${work.spec.code}): ${work.spec.detail}`,
    listingId: work.listingId,
  });
  await createSystemNote(
    attendeeNotes(work.attendeeId),
    placeholderRefundNote(work.attendeeId, work.spec, false),
    { key: unreturnedNoteKey(work), purpose: "refund_unreturned" },
  );
  await settleAttendeeRows(work.settlement);
};

/**
 * Drive a stored placeholder's refund to its recorded end. Ask the durable
 * authority (idempotent — an already-sent refund answers from its own row).
 * Finish the money records for a returned one. For anything else, record the
 * payment leg and park the refund with its recovery routes. Ends by
 * advancing the stored outcome, so replays tell the buyer what really
 * happened.
 */
export const finishPlaceholderRefund = async (
  session: ValidatedPaymentSession,
  work: PlaceholderMoneyTarget,
): Promise<PlaceholderFailureResult> => {
  await endFailedCheckoutSubscription(session.subscription);
  const refundResult = await requestSessionRefund(session);
  const refunded = providerRefundReturned(refundResult, {
    listingId: work.listingId,
    provider: session.provider,
  });
  if (refundResult.kind === "returned") {
    // The money came back: finish its records through the shared, resumable
    // completion. A ledger miss keeps the row saying "unrecorded" rather
    // than failing the buyer's answer — the refresh route finishes it.
    await completePlaceholderMoney({
      activityMessage: `Automatic refund (${work.spec.code}); booking kept at quantity 0`,
      amount: session.amountTotal,
      attendeeId: work.attendeeId,
      dueAuthority:
        refundResult.local === "due" ? refundResult.authority : null,
      listingId: work.listingId,
      occurredAt: work.occurredAt,
      onLedgerMiss: "mark_unrecorded",
      referenceIndexes: work.referenceIndexes,
      sessionId: work.sessionId,
      settlement: work.settlement,
      spec: work.spec,
    });
  } else {
    await recordUnreturnedRefund(session, work);
  }
  await advanceSessionFailure(
    work.sessionId,
    storedPlaceholderOutcome(work.spec, false),
    storedPlaceholderOutcome(work.spec, refunded),
  );
  return placeholderFailure(work.spec, refunded);
};

/** One payment's anchor rows with the single held claim picked out. */
export interface HeldAnchorSearch {
  readonly held: {
    readonly claim: RefundClaim;
    readonly record: PaymentRowRecord;
  } | null;
  readonly rows: readonly AnchorRowWork[];
}

export type HeldRefundTarget = Pick<
  PlaceholderMoneyTarget,
  "attendeeId" | "occurredAt" | "settlement"
>;

export type RefundResume = Pick<HeldAnchorSearch, "rows"> & {
  readonly target: HeldRefundTarget | null;
};

/**
 * The one anchor row still holding a claim for this payment. More than one
 * held anchor is a state no flow can mint — log it and resume nothing rather
 * than guess which money work to finish.
 */
export const findHeldAnchor = async (
  payment: TaggedPaymentReference,
  sessionId: string,
): Promise<HeldAnchorSearch> => {
  const rows = await loadAnchorRowWork(payment);
  const held = paymentRowsWith(
    rows.map((row) => row.record),
    (state) => state.claim,
  );
  if (held.length > 1) {
    logError({
      code: ErrorCode.PAYMENT_SESSION,
      detail: `Placeholder resume found ${held.length} held anchors for session ${sessionId}`,
    });
    return { held: null, rows };
  }
  const first = held[0];
  return {
    held:
      first === undefined ? null : { claim: first.value, record: first.row },
    rows,
  };
};

export const loadRefundResume = async (
  payment: TaggedPaymentReference,
  sessionId: string,
  occurredAt: (held: NonNullable<HeldAnchorSearch["held"]>) => string,
): Promise<RefundResume> => {
  const search = await findHeldAnchor(payment, sessionId);
  const { held } = search;
  return {
    rows: search.rows,
    target:
      held === null
        ? null
        : {
            attendeeId: held.record.attendeeId,
            occurredAt: occurredAt(held),
            settlement: settlementForHeldClaim(
              held.record.sessionId,
              held.claim,
            ),
          },
  };
};

/** A failed subscription checkout that was stored without a charge keeps no
 * refund claim. A paid charge on it later is a state for a person to
 * investigate, so each delivery fails. */
export const requireRefundClaim = (
  sessionId: string,
  rows: readonly unknown[],
): void => {
  if (rows.length === 0) {
    throw new Error(
      `Failed subscription checkout ${sessionId} names a paid charge that has no refund claim`,
    );
  }
};

/** The answer that a stored outcome replays as. */
const replayedAnswer = (
  outcome: StoredPaymentFailure,
): PaymentFailureResult => ({
  ...sessionAnswerOf(outcome),
  success: false,
});

/**
 * The answer to a redelivered session whose payment row holds a final
 * outcome. An outcome with the completion marker can still owe refund work:
 * finish whatever tail is still open and answer with the result. Any other
 * outcome replays exactly as it is stored, with no extra reads.
 */
export const replayHandledSession = async (
  session: ValidatedPaymentSession,
  listingId: () => number,
  stored: StoredPaymentFailure,
): Promise<PaymentFailureResult> => {
  const marker = stored.completion;
  if (marker === undefined) return replayedAnswer(stored);
  const spec = placeholderRefund(marker.code)(
    `Resumed after a crashed delivery of session ${session.id}`,
  );
  const search = await loadRefundResume(
    paidPaymentReferenceOf(session),
    session.id,
    () => businessTime(session),
  );
  if (search.target !== null) {
    return await finishPlaceholderRefund(session, {
      ...search.target,
      listingId: listingId(),
      referenceIndexes: [
        await paymentReferenceIndex(paidPaymentReferenceOf(session)),
      ],
      sessionId: session.id,
      spec,
    });
  }
  // No held claim: the tail is done except, possibly, the final words. A
  // crash between the release and the advance leaves the pending outcome on
  // a refund the durable authority knows completed.
  if (stored.refunded === true) return replayedAnswer(stored);
  if (session.subscription !== undefined) {
    requireRefundClaim(session.id, search.rows);
  }
  if (!search.rows.some((row) => row.refundStateName === "completed")) {
    return replayedAnswer(stored);
  }
  const final = storedPlaceholderOutcome(spec, true);
  await advanceSessionFailure(session.id, stored, final);
  return replayedAnswer(final);
};

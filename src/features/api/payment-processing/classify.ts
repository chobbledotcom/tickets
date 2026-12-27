/**
 * The classify step of the payment machine. Its signed price proof shows
 * that a paid session is ours. Then the step reads the booking that the
 * session carries, before anything downstream processes or refunds it.
 */

import { settingsRead } from "#db/settings/read.ts";
import {
  readSessionOrder,
  requireSignedListingId,
} from "#features/api/payment-processing/metadata.ts";
import type {
  MissingOrder,
  OrderStanding,
} from "#features/api/payment-processing/missing-order.ts";
import { replayHandledSession } from "#features/api/payment-processing/placeholder-resume.ts";
import { paymentSessionErrorLogger } from "#features/api/payment-processing/session-errors.ts";
import {
  receiptServes,
  type SessionStanding,
  sessionStanding,
} from "#features/api/payment-processing/session-standing.ts";
import type { SignedVerdict } from "#features/api/webhook-types.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import { verifiedPriceTotalOrNull } from "#shared/payment-signature.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";

/** Raise a checkout we can prove is ours but whose booking will not read. */
const logUnreadableBooking = paymentSessionErrorLogger("booking");

/**
 * Evaluate a session's price proof against its metadata:
 *  - `null`: no proof at all.
 *  - `{ valid: false }`: a proof is present but does not verify (tampered
 *    metadata, or a foreign instance that signed with its own key).
 *  - `{ valid: true, total }`: a genuine proof binding `total`.
 *
 * Only the third case proves the session is ours. The first two both classify
 * as `ignore` (see {@link classifySession}).
 */
const evaluatePriceProof = async (
  session: ValidatedPaymentSession,
): Promise<null | { valid: false } | { valid: true; total: number }> => {
  const proof = session.metadata.price_proof;
  if (!proof) return null;
  const total = await verifiedPriceTotalOrNull(session.metadata);
  return total === null ? { valid: false } : { total, valid: true };
};

/**
 * The one place the trust matrix lives, so every downstream decision reads one
 * verdict.
 *
 * A valid price proof is the *only* signal that a session is ours. It cannot be
 * forged without our key, and our checkout always attaches one, so the
 * `_origin` marker plays no part: it is unsigned and forgeable.
 *
 * `ignore` neither processes nor refunds, because refunding an unverifiable
 * session can refund another instance's payment. A corrupted session of ours is
 * a support case, not an automatic refund.
 */
type SessionClass = SignedVerdict | { verdict: "ignore" };

/** The complete answer after checking both ownership and the signed booking.
 * A session we cannot prove is ours can be acknowledged. A session we can
 * prove is ours but cannot read must remain retryable. */
export type SessionIntentResult =
  | {
      kind: "ready";
      verdict: SignedVerdict;
      intent: BookingIntent;
      receipt: boolean;
    }
  | { kind: "missing"; missing: MissingOrder }
  | { kind: "unverifiable" }
  | { kind: "unreadable" };

export const classifySession = async (
  session: ValidatedPaymentSession,
): Promise<SessionClass> => {
  const evaluation = await evaluatePriceProof(session);
  if (evaluation === null || !evaluation.valid) return { verdict: "ignore" };
  // A charge in a currency other than the site's cannot be honored at the
  // signed total — the amount is in the wrong unit. It is refused like any
  // other mismatch and refunded rather than dropped.
  if (session.currency !== settingsRead.currency.toUpperCase()) {
    return { agreed: evaluation.total, verdict: "mismatch" };
  }
  return session.amountTotal === evaluation.total
    ? { agreed: evaluation.total, verdict: "trusted" }
    : { agreed: evaluation.total, verdict: "mismatch" };
};

/** A saved placeholder can still hold refund work after order cleanup, so a
 * handled session answers with its replay. */
const missingOrderStanding = async (
  session: ValidatedPaymentSession,
  standing: SessionStanding,
): Promise<OrderStanding> => {
  if (standing.kind !== "handled") return standing;
  return {
    answer: await replayHandledSession(
      session,
      () => requireSignedListingId(session),
      standing.failure,
    ),
    kind: "handled",
  };
};

/** Classify both ownership and the booking carried by a paid session. */
export const classifySessionIntent = async (
  session: ValidatedPaymentSession,
): Promise<SessionIntentResult> => {
  const verdict = await classifySession(session);
  if (verdict.verdict === "ignore") return { kind: "unverifiable" };
  const order = await readSessionOrder(session);
  if (order.status === "unreadable") {
    logUnreadableBooking("Signed payment's booking could not be read");
    return { kind: "unreadable" };
  }
  // A full order is ready right away. A receipt proves that the session
  // settled: it serves a replay, and it books nobody. Every other missing
  // order answers from where the session stands.
  if (order.status === "read" && !order.receipt) {
    return { intent: order.intent, kind: "ready", receipt: false, verdict };
  }
  const standing = await sessionStanding(session.id, order.status === "read");
  if (order.status === "read" && receiptServes(standing)) {
    return { intent: order.intent, kind: "ready", receipt: true, verdict };
  }
  return {
    kind: "missing",
    missing: {
      reason: order.status === "read" ? "order_missing" : order.status,
      session,
      standing: await missingOrderStanding(session, standing),
    },
  };
};

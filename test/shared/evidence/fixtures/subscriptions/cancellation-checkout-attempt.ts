/** One rejected or placeholder delivery, with a real ledger refusal on demand. */
import { execute } from "#db/client.ts";
import { paymentReferenceIndex } from "#db/payment-reference-store.ts";
import { reserveSession } from "#db/processed-payments.ts";
import { sql } from "#db/sql.ts";
import { placeholderRefund } from "#payment/placeholder-refund.ts";
import type { ProviderRead } from "#payment/provider-read.ts";
import type { MalformedRejection } from "#payment/validated-session.ts";
import {
  findHeldAnchor,
  finishPlaceholderRefund,
  loadRefundResume,
} from "#routes/api/payment-processing/placeholder-resume.ts";
import { settleRejectedSubscription } from "#routes/api/payment-processing/rejected-subscription.ts";
import type { PaymentFailureResult } from "#routes/api/webhook-types.ts";
import {
  CHECKOUT_SESSION,
  type CheckoutProbe,
  checkoutReference,
  checkoutStart,
  seedHonouredCheckout,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import {
  MODEL_TIME,
  outcomeOf,
  providerSubscription,
} from "#scripts/verify-models/subscriptions/environment.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  SubscriptionStart,
  SubscriptionStatus,
} from "#shared/subscriptions/plan.ts";
import { withRefundLedgerFault } from "#test-utils/refund-ledger-fault.ts";

export type CheckoutCase = {
  scenario: string;
  shape?: "valid" | "unreadable" | "foreign";
  start?: SubscriptionStatus;
  observedStart?: SubscriptionStart;
  observedReference?: string;
  end?: SubscriptionStatus;
  cancelRefused?: boolean;
  readRefused?: boolean;
  refusal?: ProviderRead<never>;
  retry?: boolean;
  placeholder?: boolean;
  interruption?: boolean;
  protected?: "booked" | "orphaned" | "occupied" | "anchorless";
  unpaid?: boolean;
};

/** Booked and orphaned fixtures intentionally have no historical HTTP result. */
export const seedCheckoutDisposition = async (
  sample: CheckoutCase,
): Promise<void> => {
  if (sample.protected === "booked" || sample.protected === "orphaned")
    await seedHonouredCheckout(sample.protected === "orphaned");
  if (sample.protected === "occupied") await reserveSession(CHECKOUT_SESSION);
};

/** The same callback has three deliveries when it can retain unfinished work. */
export const checkoutPasses = (sample: CheckoutCase): number =>
  sample.retry ||
  sample.placeholder ||
  sample.interruption ||
  sample.protected === "anchorless"
    ? 3
    : 1;

export const configureCheckoutAttempt = (
  sample: CheckoutCase,
  attempt: number,
  probe: CheckoutProbe,
): void => {
  const firstRefusal =
    attempt === 1 &&
    (sample.retry || sample.placeholder || sample.protected === "anchorless");
  probe.patch({
    cancelRefused: firstRefusal || (sample.cancelRefused ?? false),
    observedStatus: sample.end ?? "canceled",
    readRefused: firstRefusal || (sample.readRefused ?? false),
    ...(sample.refusal !== undefined ? { refusal: sample.refusal } : {}),
  });
};

/** Only exact production refusals become facts. Unexpected errors escape. */
const expectedCheckoutFailure = (
  error: unknown,
  sample: CheckoutCase,
  attempt: number,
): boolean => {
  if (!(error instanceof Error)) return false;
  if (sample.interruption && attempt === 1)
    return (
      error.message ===
      `Money for session ${CHECKOUT_SESSION} could not be recorded`
    );
  if (sample.protected === "anchorless" && attempt > 1)
    return (
      error.message ===
      `Failed subscription checkout ${CHECKOUT_SESSION} names a paid charge that has no refund claim`
    );
  const start = sample.observedStart ?? checkoutStart(sample.start);
  const observed =
    sample.end === undefined
      ? (sample.refusal ?? { reason: "rejected_request", status: "invalid" })
      : {
          resource: providerSubscription({ ...start, status: sample.end }),
          status: "found",
        };
  return (
    error.message ===
    `Failed checkout subscription ${start.id} did not end: ${JSON.stringify(observed)}`
  );
};

const completePlaceholder = async (
  rejection: MalformedRejection,
): Promise<PaymentFailureResult> => {
  const resume = await loadRefundResume(
    checkoutReference,
    CHECKOUT_SESSION,
    () => MODEL_TIME,
  );
  const target = requireValue(
    resume.target,
    "Placeholder fixture lost held work",
  );
  const session: ValidatedPaymentSession = {
    amountTotal: 600,
    createdAt: MODEL_TIME,
    currency: "GBP",
    id: CHECKOUT_SESSION,
    metadata: rejection.metadata,
    paymentReference: checkoutReference.reference,
    paymentStatus: "paid",
    provider: "stripe",
    subscription: requireValue(
      rejection.subscription,
      "Placeholder subscription missing",
    ),
  };
  return finishPlaceholderRefund(session, {
    ...target,
    listingId: 1,
    referenceIndexes: [await paymentReferenceIndex(checkoutReference)],
    sessionId: CHECKOUT_SESSION,
    spec: placeholderRefund("malformed_charge")(
      "Synthetic rejected subscription",
    ),
  });
};

export type CheckoutAttemptResult = { threw: boolean; refunded: boolean };

/** A returned refund with failed ledger insertion leaves held recoverable work. */
export const executeCheckoutAttempt = (
  sample: CheckoutCase,
  attempt: number,
  rejection: MalformedRejection,
  entrypoint: string,
): Promise<CheckoutAttemptResult> => {
  const run = () =>
    outcomeOf<CheckoutAttemptResult>(async () => {
      const result =
        entrypoint === "placeholder"
          ? await completePlaceholder(rejection)
          : await settleRejectedSubscription(rejection);
      return { refunded: result.refunded === true, threw: false };
    }, [
      [
        (error) => expectedCheckoutFailure(error, sample, attempt),
        { refunded: false, threw: true },
      ],
    ]);
  return sample.interruption && attempt === 1
    ? withRefundLedgerFault(run)
    : run();
};

/** A later paid delivery must refuse a missing claim, not discard its plan. */
export const removeCheckoutAnchor = async (
  sample: CheckoutCase,
  attempt: number,
): Promise<void> => {
  if (sample.protected !== "anchorless" || attempt !== 1) return;
  const anchor = requireValue(
    (await findHeldAnchor(checkoutReference, CHECKOUT_SESSION)).held,
    "Anchorless fixture has no anchor to remove",
  );
  await execute(
    sql`DELETE FROM processed_payments WHERE payment_session_id = ${anchor.record.sessionId}`,
  );
};

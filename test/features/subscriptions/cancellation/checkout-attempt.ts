/** One rejected or placeholder delivery, with a real ledger refusal on demand. */
import { execute, queryAll, queryOne } from "#db/client.ts";
import { paymentReferenceIndex } from "#db/payment-reference-store.ts";
import {
  type ProcessedPayment,
  parseSessionFailure,
  reserveSession,
} from "#db/processed-payments.ts";
import { sql } from "#db/sql.ts";
import {
  findHeldAnchor,
  finishPlaceholderRefund,
  loadRefundResume,
} from "#features/api/payment-processing/placeholder-resume.ts";
import { settleRejectedSubscription } from "#features/api/payment-processing/rejected-subscription.ts";
import type { PaymentFailureResult } from "#features/api/webhook-types.ts";
import type {
  SubscriptionStart,
  SubscriptionStatus,
} from "#features/subscriptions/plan.ts";
import type { ValidatedPaymentSession } from "#payment/index.ts";
import { placeholderRefund } from "#payment/placeholder-refund.ts";
import type { ProviderRead } from "#payment/provider-read.ts";
import type { MalformedRejection } from "#payment/validated-session.ts";
import {
  CHECKOUT_SESSION,
  checkoutMoney,
  checkoutReference,
  checkoutStart,
  seedHonouredCheckout,
} from "#scripts/verify-models/fixtures/checkout.ts";
import {
  MODEL_TIME,
  outcomeOf,
  providerSubscription,
} from "#scripts/verify-models/fixtures/db.ts";
import { requireValue } from "#shared/required-value.ts";
import { readStoredBookings } from "#test/features/subscriptions/checkout/storage.ts";
import { REJECTED_REQUEST_REFUSAL } from "#test/features/subscriptions/renewals/observations.ts";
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

/** The held work and retained plan must exist before a cancellation request. */
export const atCancellation = async (id: string) => {
  const held = await findHeldAnchor(checkoutReference, CHECKOUT_SESSION);
  const plans = await queryAll(
    sql`SELECT id FROM listing_attendees WHERE subscription_id = ${id} AND quantity = 0`,
  );
  return {
    heldAtCancel: held.held === null ? 0 : 1,
    planAtCancel: plans.length,
  };
};

export const checkoutReadback = async () => {
  const plans = await readStoredBookings(sql`subscription_id != ''`);
  const { authority, ...money } = await checkoutMoney();
  const callback = await queryOne<{
    failureData: ProcessedPayment["failureData"];
  }>(
    sql`SELECT failure_data AS failureData FROM processed_payments WHERE payment_session_id = ${CHECKOUT_SESSION}`,
  );
  const failure =
    callback === null ? null : await parseSessionFailure(callback.failureData);
  return {
    ...money,
    authorityLocal:
      authority?.state.kind === "completed"
        ? authority.state.local.kind
        : "absent",
    authorityReturned: authority?.refunded.amount ?? 0,
    authorityRows: authority === null ? 0 : 1,
    durableRefunded: failure?.refunded === true,
    failureStored: failure !== null,
    plans,
  };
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
      ? (sample.refusal ?? REJECTED_REQUEST_REFUSAL)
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

type CheckoutAttemptResult = { threw: boolean; refunded: boolean };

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

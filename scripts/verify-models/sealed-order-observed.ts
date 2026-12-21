import { hmacHash } from "#crypto/hashing.ts";
import {
  type BundleRead,
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { deleteListing } from "#db/listings/delete.ts";
import { createListing } from "#db/listings/records.ts";
import {
  finalizeSessionIfUnresolved,
  markSessionFailed,
  readSessionPaymentOrNull,
  reserveSession,
  rowHolding,
} from "#db/processed-payments.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { mapSequential, once } from "#fp";
import { settlePaymentCallback } from "#routes/api/payment-callback.ts";
import { findHeldAnchor } from "#routes/api/payment-processing/placeholder-resume.ts";
import { sessionStanding } from "#routes/api/payment-processing/session-standing.ts";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  CHECKOUT_SESSION,
  type CheckoutProbe,
  checkoutMetadata,
  checkoutReference,
  checkoutStart,
  seedCheckout,
  seedHonouredCheckout,
  withCheckoutProvider,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import {
  MODEL_TIME,
  moveClockTo,
  outcomeOf,
  withModelClock,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import {
  CHECKOUT_BUNDLE_RETENTION_MS,
  PRUNE_PAYMENTS_RETENTION_MS,
  STALE_RESERVATION_MS,
  WEBHOOK_RETRY_WINDOW_DAYS,
} from "#shared/limits.ts";
import { signPrice } from "#shared/payment-signature.ts";
import type {
  SessionMetadata,
  ValidatedPaymentSession,
} from "#shared/payments.ts";
import {
  extractSessionMetadata,
  isReceiptRecord,
  receiptRecord,
} from "#shared/session-metadata.ts";
import { SQUARE_NATIVE_LIFETIME_MS } from "#shared/square/limits.ts";
import type { SubscriptionStart } from "#shared/subscriptions/plan.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { testListingInput } from "#test-utils/factories.ts";

/** The processed_payments row. `finalized` holds a booking, `failed` holds a
 * final handled outcome such as a refunded placeholder. */
export const ROW_STATES = ["none", "reserved", "finalized", "failed"] as const;
export type RowState = (typeof ROW_STATES)[number];
export type ObservedRowState = RowState | "refund_pending";

export const retentionFields = {
  age: "Int",
  deadline: "Int",
  provider: "Str",
  removed: "Bool",
  removedFailure: "Bool",
} as const;

type RetentionFact = TlaFact<typeof retentionFields>;

/** How long a provider's checkout takes payment. Stripe ends a Checkout
 * Session at most one day after it starts (`STRIPE_MAX_EXPIRY_S` in
 * src/shared/stripe.ts). Square keeps an unpaid link payable for its native
 * lifetime. */
const PAYMENT_WINDOWS = {
  square: SQUARE_NATIVE_LIFETIME_MS,
  stripe: DAY_MS,
} as const;

/** The last time a provider can deliver a payment: its payment window, then
 * its webhook retries. These are provider windows, not the retention that the
 * prune uses, so a retention that is too short fails RetentionSafe. */
const RETRY_DEADLINES = {
  square: PAYMENT_WINDOWS.square + WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS,
  stripe: PAYMENT_WINDOWS.stripe + WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS,
} as const;
type CardProvider = keyof typeof RETRY_DEADLINES;

/** Use independent provider bounds. Observe deletion through the real prune. */
const retentionFor = (provider: CardProvider): Promise<RetentionFact[]> =>
  withModelClock(async (clock) => {
    const deadline = RETRY_DEADLINES[provider];
    const ages = [
      ...new Set([
        0,
        2 * DAY_MS,
        CHECKOUT_BUNDLE_RETENTION_MS + 1,
        3 * DAY_MS + 60 * 60 * 1000 + 1,
        deadline - 1,
        deadline,
        deadline + 1,
        PRUNE_PAYMENTS_RETENTION_MS,
        PRUNE_PAYMENTS_RETENTION_MS + 1,
      ]),
    ].toSorted((left, right) => left - right);
    const token = await sealCheckoutBundle({});
    if (provider === "square") {
      // Seal before the provider creates the link.
      clock.tick(DAY_MS);
      await linkCheckoutBundleToSession(token, CHECKOUT_SESSION);
    }
    await seedRow("failed", CHECKOUT_SESSION);
    const start = clock.now;
    const factAt = async (age: number): Promise<RetentionFact> => {
      moveClockTo(clock, start + age);
      await runDatabasePruning();
      return {
        age,
        deadline,
        provider,
        removed: (await openCheckoutBundle(token)).status === "missing",
        removedFailure:
          (await readSessionPaymentOrNull(CHECKOUT_SESSION)) === null,
      };
    };
    return await mapSequential(factAt)(ages);
  });

/** Seal an order or its receipt and sign the metadata pointer for it. */
export const sealedMetadata = async (
  shape: "valid" | "unreadable",
  receipt: boolean,
): Promise<SessionMetadata> => {
  const order = checkoutMetadata(shape);
  const bundle = await sealCheckoutBundle(
    receipt ? receiptRecord(order) : order,
  );
  const pointer = { bundle, listing: "1" };
  return extractSessionMetadata({
    ...pointer,
    price_proof: `600.${signPrice(pointer, 600)}`,
  });
};

export const paidSession = async (
  receipt: boolean,
): Promise<ValidatedPaymentSession> => ({
  amountTotal: 600,
  createdAt: MODEL_TIME,
  currency: "GBP",
  id: CHECKOUT_SESSION,
  metadata: await sealedMetadata("valid", receipt),
  paymentReference: checkoutReference.reference,
  paymentStatus: "paid",
  provider: "stripe",
});

/** Run an isolated checkout observation with a bookable 600-unit listing and
 * the fake Stripe provider installed. */
export const withSealedCheckout = <Result>(
  publicKey: string,
  run: (probe: CheckoutProbe) => Promise<Result>,
  start: SubscriptionStart = checkoutStart(),
): Promise<Result> =>
  withSubscriptionDb(async () => {
    await createListing({
      ...testListingInput({ name: "Model ticket 1", unitPrice: 600 }),
      slug: "model-ticket-1",
      slugIndex: await hmacHash("model-ticket-1"),
    });
    await seedCheckout(publicKey);
    return await withCheckoutProvider(start, "none", run);
  });

/** Build a paid subscription session whose listing was deleted after checkout. */
export const deletedSubscriptionSession = async (
  start: SubscriptionStart,
): Promise<ValidatedPaymentSession> => {
  await deleteListing(1);
  return { ...(await paidSession(false)), subscription: start };
};

/** Run a subscription checkout callback with optional provider cancellation
 * refusal, mapping the expected cancellation refusal to "retry". */
export const settleSubscriptionCallback = (
  session: ValidatedPaymentSession,
  start: SubscriptionStart,
  probe: CheckoutProbe,
  refused: boolean,
): Promise<string> => {
  const updated = probe.patch({
    cancelRefused: refused,
    readRefused: refused,
  });
  return outcomeOf(
    async (): Promise<string> => (await settlePaymentCallback(session)).kind,
    [
      [
        (error) =>
          error instanceof Error &&
          error.message ===
            `Failed checkout subscription ${start.id} did not end: ${JSON.stringify(updated.refusal)}`,
        "retry",
      ],
    ],
  );
};

/** Read the stored payment row state, separating a held placeholder refund. */
export const observedRowState = async (
  sessionId: string,
): Promise<ObservedRowState> => {
  const payment = await readSessionPaymentOrNull(sessionId);
  if (payment === null) return "none";
  const holding = await rowHolding(payment);
  if (holding.kind === "booked") return "finalized";
  if (holding.kind === "none") return "reserved";
  const { held } = await findHeldAnchor(checkoutReference, sessionId);
  return held === null ? "failed" : "refund_pending";
};

/** Whether an opened checkout bundle holds a receipt. Fails loudly if missing. */
export const isReceiptBundle = (opened: BundleRead): boolean => {
  if (opened.status !== "opened") {
    throw new Error(
      `Expected an opened checkout bundle, got "${opened.status}".`,
    );
  }
  return isReceiptRecord(opened.record);
};

/** Whether the sealed checkout bundle now holds a receipt. */
export const bundleIsReceipt = async (token: string): Promise<boolean> =>
  isReceiptBundle(await openCheckoutBundle(token));

/** Prepare one payment row state through the database writers. */
export const seedRow = async (
  row: RowState,
  sessionId: string,
): Promise<void> => {
  if (row === "none") return;
  if (row === "reserved") {
    await reserveSession(sessionId);
    return;
  }
  if (row === "finalized") {
    await seedHonouredCheckout(false);
    await reserveSession(sessionId);
    await finalizeSessionIfUnresolved(sessionId, 1, checkoutReference);
    return;
  }
  await reserveSession(sessionId);
  await markSessionFailed(sessionId, {
    error: "The payment was refunded.",
    refunded: true,
  });
};

/** Whether a reserved row still claims its session, read by the real
 * standing query at each sampled age: new, at the stale limit, and past it. */
const observeReservationClaims = (): Promise<boolean[]> =>
  withModelClock(async (clock) => {
    await reserveSession(CHECKOUT_SESSION);
    const start = clock.now;
    const claimAt = async (age: number): Promise<boolean> => {
      moveClockTo(clock, start + age);
      return (
        (await sessionStanding(CHECKOUT_SESSION, false)).kind === "reserved"
      );
    };
    return await mapSequential(claimAt)([
      0,
      STALE_RESERVATION_MS,
      STALE_RESERVATION_MS + 1,
    ]);
  });

type Observations = {
  reservationClaims: readonly boolean[];
  retention: readonly RetentionFact[];
};

const observe = async (): Promise<Observations> => {
  const stripe = await retentionFor("stripe");
  const square = await retentionFor("square");
  return {
    reservationClaims: await observeReservationClaims(),
    retention: [...stripe, ...square],
  };
};

export const observeSealedOrder = once(observe);

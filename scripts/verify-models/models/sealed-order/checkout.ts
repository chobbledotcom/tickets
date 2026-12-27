import type { FakeTime } from "@std/testing/time";
import { hmacHash } from "#crypto/hashing.ts";
import {
  type BundleRead,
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
import { settlePaymentCallback } from "#features/api/payment-callback.ts";
import { findHeldAnchor } from "#features/api/payment-processing/placeholder-resume.ts";
import {
  CHECKOUT_SESSION,
  type CheckoutProbe,
  checkoutMetadata,
  checkoutPublicKey,
  checkoutReference,
  checkoutStart,
  seedCheckout,
  seedHonouredCheckout,
  withCheckoutProvider,
} from "#scripts/verify-models/fixtures/checkout.ts";
import {
  MODEL_TIME,
  outcomeOf,
  withModelClock,
} from "#scripts/verify-models/fixtures/db.ts";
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
import { testListingInput } from "#test-utils/factories.ts";

/** The processed_payments row. `finalized` holds a booking, `failed` holds a
 * final handled outcome such as a refunded placeholder. */
export const ROW_STATES = ["none", "reserved", "finalized", "failed"] as const;
export type RowState = (typeof ROW_STATES)[number];
export type ObservedRowState = RowState | "refund_pending";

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
  run: (probe: CheckoutProbe, clock: FakeTime) => Promise<Result>,
): Promise<Result> =>
  withModelClock(async (clock) => {
    await createListing({
      ...testListingInput({ name: "Model ticket 1", unitPrice: 600 }),
      slug: "model-ticket-1",
      slugIndex: await hmacHash("model-ticket-1"),
    });
    await seedCheckout(await checkoutPublicKey());
    return await withCheckoutProvider(checkoutStart(), (probe) =>
      run(probe, clock),
    );
  });

/** Build a paid subscription session whose listing was deleted after checkout. */
export const deletedSubscriptionSession = async () => {
  await deleteListing(1);
  return { ...(await paidSession(false)), subscription: checkoutStart() };
};

/** Run a subscription checkout callback with optional provider cancellation
 * refusal, mapping the expected cancellation refusal to "retry". */
export const settleSubscriptionCallback = (
  session: Awaited<ReturnType<typeof deletedSubscriptionSession>>,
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
        `Failed checkout subscription ${session.subscription.id} did not end: ${JSON.stringify(updated.refusal)}`,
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

import { FakeTime } from "@std/testing/time";
import { hmacHash } from "#crypto/hashing.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import {
  type BundleRead,
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { countRows } from "#db/client.ts";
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
import { once } from "#fp";
import { settlePaymentCallback } from "#routes/api/payment-callback.ts";
import { findHeldAnchor } from "#routes/api/payment-processing/placeholder-resume.ts";
import { sessionStanding } from "#routes/api/payment-processing/session-standing.ts";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  CHECKOUT_SESSION,
  type CheckoutProbe,
  checkoutMetadata,
  checkoutPublicKey,
  checkoutReadback,
  checkoutReference,
  checkoutStart,
  recordCheckoutBooking,
  seedCheckout,
  withCheckoutProvider,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import {
  MODEL_TIME,
  moveClockTo,
  observeInOrder,
  outcomeOf,
  seedBooking,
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
  mayPrunePaymentRow: "Bool",
  provider: "Str",
  removed: "Bool",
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
        3 * DAY_MS + 60 * 60 * 1000 + 1,
        deadline - 1,
        deadline,
        deadline + 1,
        PRUNE_PAYMENTS_RETENTION_MS + 1,
      ]),
    ].toSorted((left, right) => left - right);
    const token = await sealCheckoutBundle({});
    if (provider === "square") {
      // Seal before the provider creates the link.
      clock.tick(DAY_MS);
      await linkCheckoutBundleToSession(token, CHECKOUT_SESSION);
    }
    const start = clock.now;
    const factAt = async (age: number): Promise<RetentionFact> => {
      moveClockTo(clock, start + age);
      await runDatabasePruning();
      return {
        age,
        deadline,
        mayPrunePaymentRow: age > PRUNE_PAYMENTS_RETENTION_MS,
        provider,
        removed: (await openCheckoutBundle(token)).status === "missing",
      };
    };
    return await observeInOrder(ages, factAt);
  });

export const replayFields = {
  answer: "Str",
  bookedRows: "Int",
  bundle: "Str",
  held: "Int",
  pass: "Int",
  paymentRow: "Bool",
  refundLegs: "Int",
  refunds: "Int",
  scenario: "Str",
} as const;

type ReplayFact = TlaFact<typeof replayFields>;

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
  // single-assignment-ignore: the fake provider reads its refusal switches
  probe.cancelRefused = refused;
  // single-assignment-ignore: the fake provider reads its refusal switches
  probe.readRefused = refused;
  return outcomeOf(
    async (): Promise<string> => (await settlePaymentCallback(session)).kind,
    [
      [
        (error) =>
          error instanceof Error &&
          error.message ===
            `Failed checkout subscription ${start.id} did not end: ${JSON.stringify(probe.refusal)}`,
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
    await seedBooking({ attendeeId: 1, id: 2, listingId: 1, quantity: 1 });
    await reserveSession(sessionId);
    await finalizeSessionIfUnresolved(sessionId, 1, null);
    return;
  }
  await reserveSession(sessionId);
  await markSessionFailed(sessionId, {
    error: "The payment was refunded.",
    refunded: true,
  });
};

type ReplayStep = Pick<ReplayFact, "answer" | "pass"> &
  (
    | { scenario: "delete_attendee" }
    | { scenario: "refund"; providerRefunds: number }
  );

const observeReplay = async (
  session: ValidatedPaymentSession,
  start: SubscriptionStart,
  step: ReplayStep,
): Promise<ReplayFact> => {
  const { authorityRows, held, quantity, refundLegs } =
    await checkoutReadback(start);
  const { answer, pass, scenario } = step;
  return {
    answer,
    bookedRows:
      scenario === "delete_attendee"
        ? await countRows("listing_attendees")
        : quantity,
    bundle: (await openCheckoutBundle(session.metadata.bundle)).status,
    held,
    pass,
    paymentRow: (await readSessionPaymentOrNull(session.id)) !== null,
    refundLegs,
    refunds:
      scenario === "delete_attendee" ? authorityRows : step.providerRefunds,
    scenario,
  };
};

/** Delete the attendee through the application and replay the remaining receipt. */
const replayAfterDelete = (): Promise<ReplayFact> =>
  withSubscriptionDb(async () => {
    const session = await paidSession(true);
    await seedRow("finalized", session.id);
    await recordCheckoutBooking();
    await deleteAttendee(1);
    const answer = await settlePaymentCallback(session);
    return observeReplay(session, checkoutStart(), {
      answer: answer.kind,
      pass: 1,
      scenario: "delete_attendee",
    });
  });

/** A failed cancellation leaves real work for a later provider delivery. */
const replayRefund = (publicKey: string): Promise<ReplayFact[]> =>
  withSubscriptionDb(async () => {
    await seedCheckout(publicKey);
    using clock = new FakeTime(MODEL_TIME);
    const createdAt = clock.now;
    const start = checkoutStart();
    const session = await deletedSubscriptionSession(start);
    clock.tick(2 * DAY_MS);
    return withCheckoutProvider(start, "none", async (probe) => {
      const factOf = async (pass: number): Promise<ReplayFact> => {
        if (pass === 2) {
          moveClockTo(clock, createdAt + CHECKOUT_BUNDLE_RETENTION_MS + 1);
          await runDatabasePruning();
        }
        const answer = await settleSubscriptionCallback(
          session,
          start,
          probe,
          pass <= 2,
        );
        return await observeReplay(session, start, {
          answer,
          pass,
          providerRefunds: probe.refunds,
          scenario: "refund",
        });
      };
      return await observeInOrder([1, 2, 3, 4], factOf);
    });
  });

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
    return await observeInOrder(
      [0, STALE_RESERVATION_MS, STALE_RESERVATION_MS + 1],
      claimAt,
    );
  });

type Observations = {
  replays: readonly ReplayFact[];
  reservationClaims: readonly boolean[];
  retention: readonly RetentionFact[];
};

const observe = async (): Promise<Observations> => {
  const publicKey = await checkoutPublicKey();
  const stripe = await retentionFor("stripe");
  const square = await retentionFor("square");
  const deletion = await replayAfterDelete();
  const recovery = await replayRefund(publicKey);
  return {
    replays: [deletion, ...recovery],
    reservationClaims: await observeReservationClaims(),
    retention: [...stripe, ...square],
  };
};

export const observeSealedOrder = once(observe);

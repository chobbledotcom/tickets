import { FakeTime } from "@std/testing/time";
import { deleteAttendee } from "#db/attendees/delete.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { countRows } from "#db/client.ts";
import { deleteListing } from "#db/listings/delete.ts";
import {
  finalizeSessionIfUnresolved,
  markSessionFailed,
  readSessionPaymentOrNull,
  reserveSession,
} from "#db/processed-payments.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { once } from "#fp";
import {
  type CallbackOutcome,
  settlePaymentCallback,
} from "#routes/api/payment-callback.ts";
import { sessionStanding } from "#routes/api/payment-processing/session-standing.ts";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  CHECKOUT_SESSION,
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
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import {
  extractSessionMetadata,
  receiptRecord,
} from "#shared/session-metadata.ts";
import { SQUARE_NATIVE_LIFETIME_MS } from "#shared/square/limits.ts";
import type { SubscriptionStart } from "#shared/subscriptions/plan.ts";
import { DAY_MS } from "#shared/time-constants.ts";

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

const paidSession = async (receipt: boolean) => {
  const order = checkoutMetadata("valid");
  const bundle = await sealCheckoutBundle(
    receipt ? receiptRecord(order) : order,
  );
  const pointer = { bundle, listing: "1" };
  const metadata = extractSessionMetadata({
    ...pointer,
    price_proof: `600.${signPrice(pointer, 600)}`,
  });
  return {
    amountTotal: 600,
    createdAt: MODEL_TIME,
    currency: "GBP",
    id: CHECKOUT_SESSION,
    metadata,
    paymentReference: checkoutReference.reference,
    paymentStatus: "paid",
    provider: "stripe",
  } as const satisfies ValidatedPaymentSession;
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

/** The rows that a delivery with a readable whole order can find, each made
 * through the application. A finalized row comes with its booking and its
 * ledger legs, because one batch writes them together. */
const ROW_SETUPS = {
  failed: async (sessionId: string) => {
    await reserveSession(sessionId);
    await markSessionFailed(sessionId, {
      error: "The payment was refunded.",
      refunded: true,
    });
  },
  finalized: async (sessionId: string) => {
    await seedBooking({ attendeeId: 1, id: 1, listingId: 1, quantity: 1 });
    await reserveSession(sessionId);
    await finalizeSessionIfUnresolved(sessionId, 1, null);
    await recordCheckoutBooking();
  },
  reserved: reserveSession,
} as const;

/** Delete the attendee through the application and replay the remaining receipt. */
const replayAfterDelete = (): Promise<ReplayFact> =>
  withSubscriptionDb(async () => {
    const session = await paidSession(true);
    await ROW_SETUPS.finalized(session.id);
    await deleteAttendee(1);
    const answer = await settlePaymentCallback(session);
    return observeReplay(session, checkoutStart(), {
      answer: answer.kind,
      pass: 1,
      scenario: "delete_attendee",
    });
  });

/** A failed cancellation leaves real work for a later provider delivery. */
const replayRefund = (): Promise<ReplayFact[]> =>
  withSubscriptionDb(async () => {
    await seedCheckout(await checkoutPublicKey());
    using clock = new FakeTime(MODEL_TIME);
    const createdAt = clock.now;
    const start = checkoutStart();
    const session = { ...(await paidSession(false)), subscription: start };
    await deleteListing(1);
    clock.tick(2 * DAY_MS);
    return withCheckoutProvider(start, "none", async (probe) => {
      const factOf = async (pass: number): Promise<ReplayFact> => {
        if (pass === 2) {
          moveClockTo(clock, createdAt + CHECKOUT_BUNDLE_RETENTION_MS + 1);
          await runDatabasePruning();
        }
        // single-assignment-ignore: the fake provider reads its refusal switches
        probe.cancelRefused = pass <= 2;
        // single-assignment-ignore: the fake provider reads its refusal switches
        probe.readRefused = probe.cancelRefused;
        const answer = await outcomeOf(
          async (): Promise<string> =>
            (await settlePaymentCallback(session)).kind,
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

export type ReplayedRow = keyof typeof ROW_SETUPS;

/** What a real callback with the whole order answers when it finds `row`
 * with a live claim. Each row gets its own database. */
type Kind = CallbackOutcome["kind"];

const replayRow = (row: ReplayedRow): Promise<Kind> =>
  withSubscriptionDb(async () => {
    const session = await paidSession(false);
    await ROW_SETUPS[row](session.id);
    return (await settlePaymentCallback(session)).kind;
  });

const observeRowReplays = async (): Promise<Record<ReplayedRow, Kind>> => ({
  failed: await replayRow("failed"),
  finalized: await replayRow("finalized"),
  reserved: await replayRow("reserved"),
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
  rowReplays: Record<ReplayedRow, Kind>;
  reservationClaims: readonly boolean[];
  retention: readonly RetentionFact[];
};

const observe = async (): Promise<Observations> => {
  const stripe = await retentionFor("stripe");
  const square = await retentionFor("square");
  const deletion = await replayAfterDelete();
  const recovery = await replayRefund();
  return {
    replays: [deletion, ...recovery],
    reservationClaims: await observeReservationClaims(),
    retention: [...stripe, ...square],
    rowReplays: await observeRowReplays(),
  };
};

export const observeSealedOrder = once(observe);

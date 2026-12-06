/** The deliveries the SealedOrder model observes. Each one runs the
 * production code that makes it, on its own database. */

import {
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { countRows } from "#db/client.ts";
import {
  finalizeSessionIfUnresolved,
  markSessionFailed,
  readSessionPaymentOrNull,
  reserveSession,
  rowHolding,
} from "#db/processed-payments.ts";
import type { StoredPaymentFailure } from "#payment/row-state.ts";
import {
  isSessionRejection,
  type MalformedRejection,
  type SessionRejection,
  validatedPaymentSession,
} from "#payment/validated-session.ts";
import {
  type CallbackOutcome,
  settlePaymentCallback,
} from "#routes/api/payment-callback.ts";
import { classifySessionIntent } from "#routes/api/payment-processing/classify.ts";
import { processPaymentSession } from "#routes/api/payment-processing/index.ts";
import { settleRejectedCharge } from "#routes/api/payment-processing/rejected-target.ts";
import type {
  RejectedDelivery,
  RowState,
  SettledDelivery,
} from "#scripts/verify-models/sealed-order-receipts.ts";
import {
  CHECKOUT_SESSION,
  checkoutMetadata,
  checkoutPublicKey,
  checkoutReference,
  checkoutStart,
  recordCheckoutBooking,
  seedCheckout,
  seedHonouredCheckout,
  withCheckoutProvider,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import {
  MODEL_TIME,
  observeInOrder,
  seedBooking,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { signPrice } from "#shared/payment-signature.ts";
import type {
  SessionMetadata,
  ValidatedPaymentSession,
} from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  extractSessionMetadata,
  isReceiptRecord,
  receiptRecord,
} from "#shared/session-metadata.ts";

/** A paid session of the synthetic checkout. `order` is what the sealed
 * bundle holds, and `receipt` seals it as the copy a settled session keeps. */
export const paidSession = async (order: SessionMetadata, receipt: boolean) => {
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

/** The stored outcomes a failed row can hold: a refund that went through, and
 * one that names no refund at all. A delivery replays the outcome it finds. */
const STORED_FAILURES = {
  noRefund: { error: "This payment has already been processed.", status: 200 },
  refunded: { error: "The payment was refunded.", refunded: true },
} as const;

/** Make a failed row holding one stored outcome. */
const failedRow =
  (failure: StoredPaymentFailure) => async (sessionId: string) => {
    await reserveSession(sessionId);
    await markSessionFailed(sessionId, failure);
  };

/** The rows that a delivery with a readable whole order can find, each made
 * through the application. A finalized row comes with its booking and its
 * ledger legs, because one batch writes them together. */
export const ROW_SETUPS = {
  failed: failedRow(STORED_FAILURES.refunded),
  finalized: async (sessionId: string) => {
    await seedBooking({ attendeeId: 1, id: 1, listingId: 1, quantity: 1 });
    await reserveSession(sessionId);
    await finalizeSessionIfUnresolved(sessionId, 1, null);
    await recordCheckoutBooking();
  },
  reserved: reserveSession,
} as const;

export type ReplayedRow = keyof typeof ROW_SETUPS;

type Kind = CallbackOutcome["kind"];

/** What a real callback with a readable order gave: the answer it returned,
 * whether it made a ticket, and the row it left behind. */
export type ObservedReplay = {
  readonly answer: Kind;
  readonly books: boolean;
  readonly rowAfter: RowState;
};

/** A row fixture leaves the row it names and changes nothing else. */
type RowFixture = (sessionId: string) => Promise<unknown>;

/** Leave no row behind, so a delivery works on a session nothing has touched. */
const noRow = async (): Promise<void> => {};

/** Read the row a delivery leaves behind, by the application's own row read.
 * A row that holds neither a booking nor a final outcome is a reservation. */
const rowAfter = async (sessionId: string): Promise<RowState> => {
  const existing = await readSessionPaymentOrNull(sessionId);
  if (existing === null) return "none";
  const holding = await rowHolding(existing);
  if (holding.kind === "booked") return "finalized";
  if (holding.kind === "handled") return "failed";
  return "reserved";
};

/** Run one real callback against the session, and record what it answered,
 * whether it made a ticket, and the row it left. */
const callbackDelivery = async (
  session: ValidatedPaymentSession,
): Promise<ObservedReplay> => {
  const before = await countRows("listing_attendees");
  const answer = (await settlePaymentCallback(session)).kind;
  return {
    answer,
    books: (await countRows("listing_attendees")) > before,
    rowAfter: await rowAfter(session.id),
  };
};

/** What a delivery observation seals, and the row its fixture makes. A
 * receipt holds no buyer, so it serves a replay and never books anyone. */
export type Sealed = {
  readonly receipt: boolean;
  readonly setup: RowFixture;
};

/** Run a production call on the model checkout in the row the fixture makes.
 * Each delivery gets its own database, so no observation can disturb the
 * next. */
export const deliveryIn = async <Fact>(
  { receipt, setup }: Sealed,
  record: (session: ValidatedPaymentSession) => Promise<Fact>,
): Promise<Fact> =>
  withSubscriptionDb(async () => {
    const session = await paidSession(checkoutMetadata("valid"), receipt);
    await setup(session.id);
    return await record(session);
  });

/** What a real callback with the whole order answers when it finds `row`
 * with a live claim. */
const replayRow = (row: ReplayedRow): Promise<ObservedReplay> =>
  deliveryIn({ receipt: false, setup: ROW_SETUPS[row] }, callbackDelivery);

/** What a real callback answers for a session its ledger already records and
 * whose row is gone: a live booking replays, and an orphaned sale is
 * acknowledged as handled. Each gets its own database. */
const observeLedgerReplays = async (): Promise<readonly ObservedReplay[]> =>
  observeInOrder([false, true], async (orphaned) =>
    withSubscriptionDb(async () => {
      await seedCheckout(await checkoutPublicKey());
      await seedHonouredCheckout(orphaned);
      return await callbackDelivery(
        await paidSession(checkoutMetadata("valid"), false),
      );
    }),
  );

const observeRowReplays = async (): Promise<
  Record<ReplayedRow, ObservedReplay>
> => ({
  failed: await replayRow("failed"),
  finalized: await replayRow("finalized"),
  reserved: await replayRow("reserved"),
});

/** The result the production processor gives, and the row it leaves.
 *
 * No fixture books a fresh session. The model database seeds a listing whose
 * date column holds a bare empty string, which its reader cannot decode, so
 * the booking path cannot run here. Every row a delivery can find with a
 * readable order is covered, and a row no delivery leaves says nothing about
 * a receipt. */
const processDelivered = async (
  session: ValidatedPaymentSession,
): Promise<SettledDelivery> => {
  const classified = await classifySessionIntent(session);
  if (classified.kind !== "ready") {
    throw new Error(
      `The sealed order did not read as a booking: ${classified.kind}.`,
    );
  }
  const result = await processPaymentSession(session.id, {
    ...classified,
    session,
  });
  return { result, row: await rowAfter(session.id) };
};

const deliveredRow = (setup: RowFixture): Promise<SettledDelivery> =>
  deliveryIn({ receipt: false, setup }, processDelivered);

/** Every delivery the receipt rule observes. A failed row is delivered once
 * for each stored outcome it can hold, because a delivery replays the outcome
 * it finds. Each delivery gets its own database. */
const SETTLED_DELIVERIES: readonly RowFixture[] = [
  failedRow(STORED_FAILURES.noRefund),
  ROW_SETUPS.failed,
  ROW_SETUPS.finalized,
  reserveSession,
];

const isMalformedCharge = (
  refused: SessionRejection | ValidatedPaymentSession,
): refused is MalformedRejection =>
  isSessionRejection(refused) && refused.reason === "malformed_charge";

/** The charge the rejected path chases. The session boundary refuses a
 * session whose amount it cannot read, and still names the charge it took. */
const rejectionOf = (session: ValidatedPaymentSession): MalformedRejection =>
  requireValue(
    [
      validatedPaymentSession({
        amountTotal: null,
        createdAt: MODEL_TIME,
        currency: "GBP",
        id: session.id,
        metadata: session.metadata,
        paymentReference: session.paymentReference,
        paymentStatus: "paid",
        provider: session.provider,
      }),
    ].find(isMalformedCharge),
    "The session boundary did not refuse the model charge",
  );

/** One rejected-charge delivery: the order the sealed bundle holds, and the
 * row its fixture makes. */
type RejectedFixture = {
  readonly order: "unreadable" | "valid";
  readonly setup: RowFixture;
};

/* jscpd:ignore-start -- static data, not code */
/** Every rejected-charge delivery the model observes. An order that does not
 * read as a booking gives its row back, so both shapes start from no row. */
const REJECTED_DELIVERIES: readonly RejectedFixture[] = [
  { order: "valid", setup: noRow },
  { order: "unreadable", setup: noRow },
  { order: "valid", setup: ROW_SETUPS.failed },
  { order: "valid", setup: ROW_SETUPS.finalized },
  { order: "valid", setup: reserveSession },
];
/* jscpd:ignore-end */

/** Run the real rejected-charge handler against the row the fixture makes,
 * and record the row it leaves and whether the order gave way to a receipt.
 * Each delivery gets its own database. */
const rejectedDelivery = async ({
  order,
  setup,
}: RejectedFixture): Promise<RejectedDelivery> =>
  withSubscriptionDb(async () => {
    await seedCheckout(await checkoutPublicKey());
    const session = await paidSession(checkoutMetadata(order), false);
    await setup(session.id);
    await withCheckoutProvider(checkoutStart(), "none", async () =>
      settleRejectedCharge(rejectionOf(session)),
    );
    const bundle = await openCheckoutBundle(session.metadata.bundle);
    return {
      receipt: bundle.status === "opened" && isReceiptRecord(bundle.record),
      row: await rowAfter(session.id),
    };
  });

/** What the producer needs from the deliveries: what a real callback gave
 * for each row and for a recorded ledger, and the rows each writer leaves
 * with the order replaced. */
export type Deliveries = {
  readonly healedRows: readonly ObservedReplay[];
  readonly rejectedDeliveries: readonly RejectedDelivery[];
  readonly rowReplays: Record<ReplayedRow, ObservedReplay>;
  readonly settledDeliveries: readonly SettledDelivery[];
};

export const observeDeliveries = async (): Promise<Deliveries> => ({
  healedRows: await observeLedgerReplays(),
  rejectedDeliveries: await observeInOrder(
    REJECTED_DELIVERIES,
    rejectedDelivery,
  ),
  rowReplays: await observeRowReplays(),
  settledDeliveries: await observeInOrder(SETTLED_DELIVERIES, deliveredRow),
});

import { FakeTime } from "@std/testing/time";
import { mapBooking } from "#accounting/mappers.ts";
import { postTransferGroups } from "#accounting/store.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { queryOnePrimary } from "#db/client.ts";
import { deleteListing } from "#db/listings/delete.ts";
import {
  finalizeSessionIfUnresolved,
  readSessionPaymentOrNull,
  reserveSession,
} from "#db/processed-payments.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import { settlePaymentCallback } from "#routes/api/payment-callback.ts";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  CHECKOUT_SESSION,
  checkoutMetadata,
  checkoutPublicKey,
  checkoutReadback,
  checkoutReference,
  checkoutStart,
  seedCheckout,
  withCheckoutProvider,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import {
  MODEL_TIME,
  outcomeOf,
  seedBooking,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { PRUNE_PAYMENTS_RETENTION_MS } from "#shared/limits.ts";
import { DAY_MS } from "#shared/now.ts";
import { signPrice } from "#shared/payment-signature.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import {
  extractSessionMetadata,
  receiptRecord,
} from "#shared/session-metadata.ts";

export const retentionFields = {
  age: "Int",
  deadline: "Int",
  mayPrunePaymentRow: "Bool",
  provider: "Str",
  removed: "Bool",
} as const;

type RetentionFact = TlaFact<typeof retentionFields>;

const RETRY_DEADLINES = {
  square: 183 * DAY_MS,
  stripe: 4 * DAY_MS,
} as const;
type CardProvider = keyof typeof RETRY_DEADLINES;

/** Use independent provider bounds. Observe deletion through the real prune. */
const retentionFor = (provider: CardProvider): Promise<RetentionFact[]> =>
  withSubscriptionDb(async () => {
    using clock = new FakeTime(MODEL_TIME);
    const start = clock.now;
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
    ].sort((left, right) => left - right);
    const token = await sealCheckoutBundle({});
    if (provider === "square") {
      await linkCheckoutBundleToSession(token, CHECKOUT_SESSION);
    }
    const facts: RetentionFact[] = [];
    for (const age of ages) {
      clock.now = start + age;
      await runDatabasePruning();
      facts.push({
        age,
        deadline,
        mayPrunePaymentRow: age > PRUNE_PAYMENTS_RETENTION_MS,
        provider,
        removed: (await openCheckoutBundle(token)).status === "missing",
      });
    }
    return facts;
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

const callback = (session: ValidatedPaymentSession) =>
  settlePaymentCallback(session, "Webhook");

/** Delete the attendee through the application and replay the remaining receipt. */
const replayAfterDelete = (): Promise<ReplayFact> =>
  withSubscriptionDb(async () => {
    await seedBooking({ attendeeId: 1, id: 1, listingId: 1, quantity: 1 });
    const session = await paidSession(true);
    await reserveSession(session.id);
    await finalizeSessionIfUnresolved(session.id, 1, null);
    await postTransferGroups([
      await mapBooking({
        amountPaid: 600,
        attendeeId: 1,
        bookingFee: 0,
        eventId: session.id,
        lines: [{ gross: 600, listingId: 1 }],
        modifiers: [],
        occurredAt: MODEL_TIME,
      }),
    ]);
    await deleteAttendee(1);
    const answer = await callback(session);
    const { authorityRows, held, refundLegs } = await checkoutReadback(
      checkoutStart(),
    );
    const booking = await queryOnePrimary(
      sql`SELECT 1 FROM listing_attendees LIMIT 1`,
    );
    return {
      answer: answer.kind,
      bookedRows: booking === null ? 0 : 1,
      bundle: (await openCheckoutBundle(session.metadata.bundle)).status,
      held,
      pass: 1,
      paymentRow: (await readSessionPaymentOrNull(session.id)) !== null,
      refundLegs,
      refunds: authorityRows,
      scenario: "delete_attendee",
    };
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
    clock.now += 2 * DAY_MS;
    return withCheckoutProvider(start, "none", async (probe) => {
      const facts: ReplayFact[] = [];
      for (const pass of [1, 2, 3, 4]) {
        if (pass === 2) {
          clock.now = createdAt + RETRY_DEADLINES.stripe + 1;
          await runDatabasePruning();
        }
        probe.cancelRefused = pass <= 2;
        probe.readRefused = probe.cancelRefused;
        const answer = await outcomeOf(
          async (): Promise<string> => (await callback(session)).kind,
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
        const { held, quantity, refundLegs } = await checkoutReadback(start);
        facts.push({
          answer,
          bookedRows: quantity,
          bundle: (await openCheckoutBundle(session.metadata.bundle)).status,
          held,
          pass,
          paymentRow: (await readSessionPaymentOrNull(session.id)) !== null,
          refundLegs,
          refunds: probe.refunds,
          scenario: "refund",
        });
      }
      return facts;
    });
  });

type Observations = {
  replays: readonly ReplayFact[];
  retention: readonly RetentionFact[];
};

let observed: Promise<Observations> | undefined;

const observe = async (): Promise<Observations> => {
  const stripe = await retentionFor("stripe");
  const square = await retentionFor("square");
  const deletion = await replayAfterDelete();
  const recovery = await replayRefund();
  return {
    replays: [deletion, ...recovery],
    retention: [...stripe, ...square],
  };
};

export const observeSealedOrder = () => (observed ??= observe());

/** Synthetic provider replies and persisted readback, not an orchestration copy. */
import { stub } from "@std/testing/mock";
import { bookingEventGroup, mapBooking } from "#accounting/mappers.ts";
import { postTransferGroups } from "#accounting/store.ts";
import { generateKeyPair } from "#crypto/hybrid.ts";
import { ensureDefaultAttendeeStatus } from "#db/attendee-statuses.ts";
import { execute, queryAll } from "#db/client.ts";
import { paymentReferenceIndex } from "#db/payment-reference-store.ts";
import { loadRefundAuthorityByReference } from "#db/provider-refund-authority.ts";
import { sql } from "#db/sql.ts";
import { once, sumOf } from "#fp";
import type { ProviderRead } from "#payment/provider-read.ts";
import { taggedPaymentReference } from "#payment/provider-reference.ts";
import { findHeldAnchor } from "#routes/api/payment-processing/placeholder-resume.ts";
import { type RecordCell, recordCell } from "#scripts/fp.ts";
import {
  installPublicKey,
  MODEL_TIME,
  providerSubscription,
  seedBooking,
  seedBookingParents,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { signPrice } from "#shared/payment-signature.ts";
import type { SessionMetadata } from "#shared/payments.ts";
import { extractSessionMetadata } from "#shared/session-metadata.ts";
import { stripeApi } from "#shared/stripe.ts";
import type { SubscriptionStart } from "#shared/subscriptions/plan.ts";

export const checkoutStart = (
  status: SubscriptionStart["status"] = "trialing",
): SubscriptionStart => ({
  amount: 600,
  id: "sub_failed",
  interval: "month",
  listingId: 1,
  status,
});
export const checkoutReference = taggedPaymentReference("stripe", "pi_failed");
export const CHECKOUT_SESSION = "cs_failed";

/** The public key belongs only to this synthetic run. The private half is unused. */
export const checkoutPublicKey: () => Promise<string> = once(
  async (): Promise<string> => (await generateKeyPair()).publicKey,
);
export const seedCheckout = async (publicKey: string): Promise<void> => {
  await installPublicKey(publicKey);
  await ensureDefaultAttendeeStatus();
  await seedBookingParents(1, 1);
};

/** A signed unreadable order is still ours, but cannot create plan rows. */
export const checkoutMetadata = (
  shape: "valid" | "unreadable" | "foreign",
): SessionMetadata => {
  const metadata: SessionMetadata = extractSessionMetadata({
    email: "model@example.invalid",
    items:
      shape === "unreadable" ? "{" : JSON.stringify([{ e: 1, p: 600, q: 1 }]),
    name: "Synthetic subscriber",
    tax_policy: JSON.stringify({ mode: "none" }),
  });
  return {
    ...metadata,
    price_proof:
      shape === "foreign"
        ? `600.${"A".repeat(44)}`
        : `600.${signPrice(metadata, 600)}`,
  };
};

/** Record the sale for the synthetic checkout used by the replay models. */
const recordCheckoutBooking = async (): Promise<void> => {
  const booking = await mapBooking({
    amountPaid: 600,
    attendeeId: 1,
    bookingFee: 0,
    eventId: CHECKOUT_SESSION,
    lines: [{ gross: 600, listingId: 1 }],
    modifiers: [],
    occurredAt: MODEL_TIME,
  });
  await postTransferGroups([booking]);
};

/** A booked row or orphaned sale is durable evidence of a successful purchase. */
export const seedHonouredCheckout = async (
  orphaned: boolean,
): Promise<void> => {
  await seedBooking({
    attendeeId: 1,
    id: 2,
    listingId: 1,
    plan: { ...checkoutStart(), tax: 0 },
    quantity: 1,
  });
  await execute(
    sql`UPDATE listing_attendees SET ledger_event_group = ${await bookingEventGroup(CHECKOUT_SESSION)} WHERE id = 2`,
  );
  await recordCheckoutBooking();
  if (orphaned) await execute(sql`DELETE FROM listing_attendees WHERE id = 2`);
};

type CheckoutState = {
  cancelRefused: boolean;
  readRefused: boolean;
  refundRefused: boolean;
  refusal: ProviderRead<never>;
  refunds: number;
  refundReference: string;
};

export type CheckoutProbe = RecordCell<CheckoutState>;

/** A successful refund changes what the next payment read returns. */
export const withCheckoutReplies = async <Result>(
  replies: {
    cancel: typeof stripeApi.cancelSubscription;
    read: typeof stripeApi.readSubscription;
    refund: (reference: string) => boolean;
    refunds: () => number;
  },
  run: () => Promise<Result>,
): Promise<Result> => {
  using _cancel = stub(stripeApi, "cancelSubscription", replies.cancel);
  using _read = stub(stripeApi, "readSubscription", replies.read);
  using _refund = stub(stripeApi, "refundCharge", (request) =>
    Promise.resolve(
      replies.refund(request.paymentReference)
        ? { amount: request.charge.captured, kind: "completed" as const }
        : { kind: "not_sent" as const, reason: "not_configured" as const },
    ),
  );
  using _paymentIntent = stub(stripeApi, "readPaymentIntent", (id) =>
    Promise.resolve({
      resource: {
        id,
        latest_charge: {
          amount_captured: 600,
          amount_refunded: 600 * Math.min(replies.refunds(), 1),
          captured: true,
          currency: "gbp",
          paid: true,
          status: "succeeded",
        },
      },
      status: "found",
    }),
  );
  return await run();
};

export const withCheckoutProvider = <Result>(
  start: SubscriptionStart,
  run: (probe: CheckoutProbe) => Promise<Result>,
): Promise<Result> => {
  const probe = recordCell<CheckoutState>({
    cancelRefused: false,
    readRefused: false,
    refundReference: "",
    refundRefused: false,
    refunds: 0,
    refusal: { reason: "rejected_request", status: "invalid" },
  });
  const answer = (id: string, refused: boolean) =>
    Promise.resolve(
      refused
        ? probe.get().refusal
        : {
            resource: providerSubscription({
              ...start,
              id,
              status: "canceled",
            }),
            status: "found" as const,
          },
    );
  return withCheckoutReplies(
    {
      cancel: (id) => answer(id, probe.get().cancelRefused),
      read: (id) => answer(id, probe.get().readRefused),
      refund: (refundReference) => {
        const { refunds, refundRefused } = probe.get();
        if (refundRefused) return false;
        probe.patch({ refundReference, refunds: refunds + 1 });
        return true;
      },
      refunds: () => probe.get().refunds,
    },
    () => run(probe),
  );
};

export const checkoutMoney = async () => {
  const anchors = await findHeldAnchor(checkoutReference, CHECKOUT_SESSION);
  const authority = await loadRefundAuthorityByReference(
    await paymentReferenceIndex(checkoutReference),
  );
  const legs = await queryAll<{ amount: number; kind: string }>(
    sql`SELECT amount, kind FROM transfers`,
  );
  const refunds = legs.filter((leg) => leg.kind === "refund_cash");
  return {
    authority,
    held: anchors.held === null ? 0 : 1,
    paymentLegs: legs.filter((leg) => leg.kind === "payment").length,
    refundCash: sumOf((leg: { amount: number }) => leg.amount)(refunds),
    refundLegs: refunds.length,
  };
};

export const refundReadback = async () => {
  const plans = await queryAll<{ quantity: number }>(
    sql`SELECT quantity FROM listing_attendees WHERE subscription_id != '' ORDER BY id`,
  );
  const { authority, ...money } = await checkoutMoney();
  return {
    ...money,
    places: plans[0]?.quantity ?? -1,
    plans: plans.length,
    returned: authority?.refunded.amount ?? 0,
  };
};

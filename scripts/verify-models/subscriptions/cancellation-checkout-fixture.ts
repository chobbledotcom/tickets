/** Synthetic provider replies and persisted readback, not an orchestration copy. */
import { stub } from "@std/testing/mock";
import { bookingEventGroup, mapBooking } from "#accounting/mappers.ts";
import { postTransferGroups } from "#accounting/store.ts";
import { generateKeyPair } from "#crypto/hybrid.ts";
import { ensureDefaultAttendeeStatus } from "#db/attendee-statuses.ts";
import { execute, queryAll, queryOne } from "#db/client.ts";
import { paymentReferenceIndex } from "#db/payment-reference-store.ts";
import {
  type ProcessedPayment,
  parseSessionFailure,
} from "#db/processed-payments.ts";
import { loadRefundAuthorityByReference } from "#db/provider-refund-authority.ts";
import { sql } from "#db/sql.ts";
import { once } from "#fp";
import type { ProviderRead } from "#payment/provider-read.ts";
import { taggedPaymentReference } from "#payment/provider-reference.ts";
import { findHeldAnchor } from "#routes/api/payment-processing/placeholder-resume.ts";
import { type RecordCell, recordCell } from "#scripts/fp.ts";
import type { CancellationFacts } from "#scripts/verify-models/subscriptions/cancellation-facts.ts";
import {
  type CancellationProbe,
  type CancellationProvider,
  cancellationLedgerSummary,
  cancellationProbe,
  observeCancellationRead,
  withWrongReadTarget,
} from "#scripts/verify-models/subscriptions/cancellation-support.ts";
import {
  installPublicKey,
  MODEL_TIME,
  providerSubscription,
  seedBooking,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { signPrice } from "#shared/payment-signature.ts";
import type { SessionMetadata } from "#shared/payments.ts";
import { requestProviderRefund } from "#shared/provider-refunds.ts";
import { extractSessionMetadata } from "#shared/session-metadata.ts";
import { stripeApi } from "#shared/stripe.ts";
import {
  SUBSCRIPTION_NODE_OF,
  type SubscriptionStart,
} from "#shared/subscriptions/plan.ts";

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
  await seedBooking({ attendeeId: 1, id: 1, listingId: 1, quantity: 0 });
  await execute(sql`DELETE FROM listing_attendees WHERE id = 1`);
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
export const recordCheckoutBooking = async (): Promise<void> => {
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

export type CheckoutProbeState = CancellationProbe & {
  observedStatus: SubscriptionStart["status"];
  providerStatus: SubscriptionStart["status"];
  cancelRefused: boolean;
  readRefused: boolean;
  refundRefused: boolean;
  refusal: ProviderRead<never>;
  confirmed: boolean;
  refunds: number;
  refundBeforeEnd: number;
  order: number;
  endOrder: number;
  refundOrder: number;
  heldAtCancel: number;
  planAtCancel: number;
  refundReference: string;
};

export type CheckoutProbe = RecordCell<CheckoutProbeState>;

/** Provider calls are observed here. The supplied answers are assumptions. */
export const withCheckoutProvider: CancellationProvider<
  SubscriptionStart,
  CheckoutProbe
> = async (start, fault, run) => {
  const probe = recordCell<CheckoutProbeState>({
    ...cancellationProbe(),
    cancelRefused: false,
    confirmed: SUBSCRIPTION_NODE_OF[start.status] === "ended",
    endOrder: 0,
    heldAtCancel: 0,
    observedStatus: "canceled",
    order: 0,
    planAtCancel: 0,
    providerStatus: start.status,
    readRefused: false,
    refundBeforeEnd: 0,
    refundOrder: 0,
    refundReference: "",
    refundRefused: false,
    refunds: 0,
    refusal: { reason: "rejected_request", status: "invalid" },
  });
  const answer = (id: string) => {
    const current = probe.get();
    const status = current.observedStatus;
    const endedNow =
      SUBSCRIPTION_NODE_OF[status] === "ended" && !current.confirmed;
    probe.patch(
      endedNow
        ? {
            confirmed: true,
            endOrder: current.order + 1,
            order: current.order + 1,
            providerStatus: status,
          }
        : { providerStatus: status },
    );
    return {
      resource: providerSubscription({
        ...start,
        id,
        status,
      }),
      status: "found" as const,
    };
  };
  const cancelSubscription: typeof stripeApi.cancelSubscription = async (
    id,
  ) => {
    const held = await findHeldAnchor(checkoutReference, CHECKOUT_SESSION);
    const planRows = await queryAll(
      sql`SELECT id FROM listing_attendees WHERE subscription_id = ${start.id} AND quantity = 0`,
    );
    const current = probe.get();
    const updated = probe.patch({
      cancels: current.cancels + 1,
      heldAtCancel: held.held === null ? 0 : 1,
      order: current.order + 1,
      planAtCancel: planRows.length,
      requestId: id,
    });
    if (fault === "refund-before-confirmed-end") {
      // Inject the missing ordering guard at the provider boundary. This sends
      // through the real durable refund authority before cancellation answers.
      await requestProviderRefund({
        callbackSessionId: CHECKOUT_SESSION,
        evidence: { kind: "read_provider" },
        mode: "send",
        reference: checkoutReference,
      });
    }
    return updated.cancelRefused ? updated.refusal : answer(id);
  };
  const readSubscription: typeof stripeApi.readSubscription = (id) => {
    const updated = probe.patch({ order: probe.get().order + 1 });
    observeCancellationRead(probe, "subscription", id, start.id);
    return Promise.resolve(updated.readRefused ? updated.refusal : answer(id));
  };
  const refundCharge: typeof stripeApi.refundCharge = (request) => {
    const current = probe.get();
    if (current.refundRefused) {
      return Promise.resolve({ kind: "not_sent", reason: "not_configured" });
    }
    const order = current.order + 1;
    probe.patch({
      order,
      refundBeforeEnd: current.confirmed
        ? current.refundBeforeEnd
        : current.refundBeforeEnd + 1,
      refundOrder: order,
      refundReference: request.paymentReference,
      refunds: current.refunds + 1,
    });
    return Promise.resolve({
      amount: request.charge.captured,
      kind: "completed" as const,
    });
  };
  using _cancel = stub(stripeApi, "cancelSubscription", cancelSubscription);
  using _paymentIntent = stub(stripeApi, "readPaymentIntent", (id) =>
    Promise.resolve({
      resource: {
        id,
        latest_charge: {
          amount_captured: 600,
          amount_refunded: 600 * Math.min(probe.get().refunds, 1),
          captured: true,
          currency: "gbp",
          paid: true,
          status: "succeeded",
        },
      },
      status: "found",
    }),
  );
  using _read = stub(
    stripeApi,
    "readSubscription",
    withWrongReadTarget(
      fault === "wrong-checkout-subscription-read",
      readSubscription,
    ),
  );
  using _refund = stub(stripeApi, "refundCharge", refundCharge);
  return await run(probe);
};

type Readback = Pick<
  CancellationFacts["checkouts"][number],
  | "bookingId"
  | "attendeeId"
  | "listingId"
  | "after"
  | "quantity"
  | "planRows"
  | "planKept"
  | "held"
  | "authorityRows"
  | "authorityReturned"
  | "authorityLocal"
  | "refundLegs"
  | "refundCash"
  | "paymentLegs"
  | "durableRefunded"
  | "failureStored"
>;

export const checkoutReadback = async (
  start: SubscriptionStart,
): Promise<Readback> => {
  const plans = await queryAll<{
    id: number;
    attendee_id: number;
    listing_id: number;
    subscription_id: string;
    subscription_status: string;
    quantity: number;
    recurring_price: number;
    recurring_tax: number;
    recurring_interval: string;
  }>(
    sql`SELECT id, attendee_id, listing_id, subscription_id, subscription_status, quantity, recurring_price, recurring_tax, recurring_interval FROM listing_attendees WHERE subscription_id != ''`,
  );
  const plan = plans[0];
  const anchors = await findHeldAnchor(checkoutReference, CHECKOUT_SESSION);
  const authority = await loadRefundAuthorityByReference(
    await paymentReferenceIndex(checkoutReference),
  );
  const legs = await queryAll<{ amount: number; kind: string }>(
    sql`SELECT amount, kind FROM transfers`,
  );
  const callback = await queryOne<{
    failureData: ProcessedPayment["failureData"];
  }>(
    sql`SELECT failure_data AS failureData FROM processed_payments WHERE payment_session_id = ${CHECKOUT_SESSION}`,
  );
  const failure =
    callback === null ? null : await parseSessionFailure(callback.failureData);
  const refund = cancellationLedgerSummary(legs, "refund_cash");
  return {
    after: plan?.subscription_status ?? "absent",
    attendeeId: plan?.attendee_id ?? -1,
    authorityLocal:
      authority?.state.kind === "completed"
        ? authority.state.local.kind
        : "absent",
    authorityReturned: authority?.refunded.amount ?? 0,
    authorityRows: authority === null ? 0 : 1,
    bookingId: plan?.id ?? -1,
    durableRefunded: failure?.refunded === true,
    failureStored: failure !== null,
    held: anchors.held === null ? 0 : 1,
    listingId: plan?.listing_id ?? -1,
    paymentLegs: legs.filter((leg) => leg.kind === "payment").length,
    planKept:
      plan !== undefined &&
      plan.subscription_id === start.id &&
      plan.recurring_price === start.amount &&
      plan.recurring_tax === 0 &&
      plan.recurring_interval === start.interval,
    planRows: plans.length,
    quantity: plan?.quantity ?? -1,
    refundCash: refund.cash,
    refundLegs: refund.matching,
  };
};

import { expect } from "@std/expect";
import { returnsNext, stub } from "@std/testing/mock";
import { queryAll, queryOne } from "#db/client.ts";
import { updateListing } from "#db/listings/records.ts";
import { sql } from "#db/sql.ts";
import { findHeldAnchor } from "#features/api/payment-processing/placeholder-resume.ts";
import type { SubscriptionStatus } from "#features/subscriptions/plan.ts";
import type { ProviderRead } from "#payment/provider-read.ts";
import { taggedPaymentReference } from "#payment/provider-reference.ts";
import { handleRequest } from "#routes";
import { requireValue } from "#shared/required-value.ts";
import { type StripeApi, stripeApi } from "#shared/stripe/index.ts";
import type {
  StripeCheckoutSession,
  StripeSubscription,
} from "#shared/stripe/schemas.ts";
import { checkoutIntent, checkoutItem } from "#test-utils/checkout-items.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  signedMeta,
  singleItem,
  type TestListingOverrides,
} from "#test-utils/factories.ts";
import { mockRequest, mockWebhookRequest } from "#test-utils/request.ts";
import { withProof } from "#test-utils/sealed-checkout.ts";
import { setupStripe, stubWebhookVerify } from "#test-utils/settings.ts";
import {
  stripeCheckoutSession,
  stripeSubscription,
  subscriptionItems,
} from "#test-utils/stripe/payloads.ts";
import {
  type StartedSubscription,
  withSubscriptionStarted,
} from "#test-utils/stripe/subscription-checkout.ts";
import { stubRefundPayment } from "#test-utils/webhooks/stripe.ts";

export const SESSION_ID = "cs_failed_subscription";
export const SUBSCRIPTION_ID = "sub_failed_subscription";

export const stubSubscriptionCheckoutWebhook = (started: StartedSubscription) =>
  stubWebhookVerify({
    data: {
      object: stripeCheckoutSession({
        ...started.session,
        invoice: "in_first",
        mode: "subscription",
        payment_intent: null,
        subscription: started.subscription.id,
      }),
    },
    id: "evt_failed_subscription",
    type: "checkout.session.completed",
  });

export const deliverSubscriptionCheckoutWebhook = () =>
  handleRequest(mockWebhookRequest({}, { "stripe-signature": "sig_valid" }));

export const EXPECTED_PLACEHOLDER = {
  quantity: 0,
  recurring_interval: "month",
  recurring_price: 1200,
  recurring_tax: 200,
  subscription_id: SUBSCRIPTION_ID,
  subscription_status: "trialing",
};

/** A paid subscription checkout for `listingId`. The fields of `session`
 * replace the matching fields of the session. */
export const startedCheckout = (
  listingId: number,
  session: Partial<StripeCheckoutSession> = {},
): StartedSubscription => ({
  session: {
    amount_total: 2000,
    id: SESSION_ID,
    metadata: signedMeta(
      {
        email: "member@example.com",
        items: singleItem(listingId, 2, 2000),
        name: "Member",
        tax_policy: JSON.stringify({
          mode: "calculate_from_total",
          rateBasisPoints: 2000,
        }),
      },
      2000,
    ),
    ...session,
  },
  subscription: {
    id: SUBSCRIPTION_ID,
    items: subscriptionItems("month", 600, 2),
    metadata: { listing_id: String(listingId) },
    status: "trialing",
  },
});

export const checkoutListingId = async (
  overrides: TestListingOverrides = {},
): Promise<number> => {
  const listing = await createTestListing({
    maxAttendees: 10,
    maxQuantity: 2,
    unitPrice: 1000,
    ...overrides,
  });
  if (overrides.active === false)
    await updateListing(listing.id, { active: false });
  return listing.id;
};

export const deliver = () =>
  handleRequest(mockRequest(`/payment/success?session_id=${SESSION_ID}`));

export const storedPlans = (listingId: number) =>
  queryAll(
    sql`SELECT quantity, recurring_price, recurring_tax, recurring_interval,
          subscription_id, subscription_status
     FROM listing_attendees WHERE listing_id = ${listingId}`,
  );

export const expectPlan = async (
  listingId: number,
  expected = EXPECTED_PLACEHOLDER,
): Promise<void> => {
  expect(await storedPlans(listingId)).toEqual([expected]);
};

export const placeholderOwner = async (listingId: number): Promise<number> => {
  const row = await queryOne<{ attendee_id: number }>(
    sql`SELECT attendee_id FROM listing_attendees WHERE listing_id = ${listingId}`,
  );
  return requireValue(row, "Failed checkout placeholder not found").attendee_id;
};
export const heldAnchor = () =>
  findHeldAnchor(taggedPaymentReference("stripe", "pi_first"), SESSION_ID);

export const expectHeldPlan = async (listingId: number): Promise<void> => {
  await expectPlan(listingId);
  const held = requireValue(
    (await heldAnchor()).held,
    "Refund claim not found",
  );
  expect(held.record.attendeeId).toBe(await placeholderOwner(listingId));
};

type ActionSpy = { readonly calls: readonly unknown[] };

export const expectActions = (
  cancel: ActionSpy,
  refund: ActionSpy,
  cancellations: number,
  refunds: number,
): void => {
  expect(cancel.calls).toHaveLength(cancellations);
  expect(refund.calls).toHaveLength(refunds);
};

export const expectStatuses = async (
  request: () => Promise<Response>,
  ...statuses: number[]
): Promise<void> => {
  for (const status of statuses) expect((await request()).status).toBe(status);
};

export const observedSubscription = (
  id: string,
  status: SubscriptionStatus,
): ProviderRead<StripeSubscription> => ({
  resource: stripeSubscription({ id, status }),
  status: "found",
});
export const withCheckoutActions = async (
  started: StartedSubscription,
  cancelSubscription: StripeApi["cancelSubscription"],
  body: (actions: { cancel: ActionSpy; refund: ActionSpy }) => Promise<void>,
): Promise<void> => {
  using cancel = stub(stripeApi, "cancelSubscription", cancelSubscription);
  using refund = stubRefundPayment("re_failed_subscription", 2000);
  using _env = withEnv({ TEST_EXPECT_ERROR: "1" });
  await withSubscriptionStarted(started, () => body({ cancel, refund }));
};

export const withRejectedCheckout = (
  listingId: number,
  reason: "malformed charge" | "unpaid malformed charge",
  foreign: boolean,
  body: (session: Partial<StripeCheckoutSession>) => Promise<void>,
  metadata?: Record<string, string>,
): Promise<void> => {
  const started = startedCheckout(listingId);
  const sent =
    metadata ??
    requireValue(started.session.metadata, "Checkout metadata not found");
  const session: Partial<StripeCheckoutSession> = {
    ...started.session,
    amount_total: null,
    metadata: foreign
      ? { ...sent, price_proof: `2000.${"A".repeat(44)}` }
      : sent,
    ...(reason === "unpaid malformed charge"
      ? { payment_status: "unpaid" as const }
      : {}),
  };
  return withSubscriptionStarted({ ...started, session }, () => body(session));
};

/** The metadata of the same order as `startedCheckout`, sealed in a bundle
 * the way a Stripe checkout carries it. */
export const sealedCheckoutMetadata = async (
  listingId: number,
): Promise<Record<string, string>> =>
  (
    await withProof(
      checkoutIntent({
        email: "member@example.com",
        items: [checkoutItem({ listingId, quantity: 2, unitPrice: 1000 })],
        name: "Member",
        taxPolicy: { mode: "calculate_from_total", rateBasisPoints: 2000 },
      }),
      "stripe",
    )
  ).wire;

export const withUntouchedSubscription = async (
  body: (listingId: number) => Promise<void>,
): Promise<void> => {
  await setupStripe();
  const listingId = await checkoutListingId();
  using cancel = stub(
    stripeApi,
    "cancelSubscription",
    returnsNext([
      Promise.resolve(observedSubscription(SUBSCRIPTION_ID, "canceled")),
    ]),
  );
  using refund = stubRefundPayment("re_must_not_refund", 2000);
  await body(listingId);
  expectActions(cancel, refund, 0, 0);
};

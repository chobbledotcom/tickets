/** Execute the real Stripe callers with a local client. Replies are assumptions. */

import { assert, assertEquals } from "@std/assert";
import { stub } from "@std/testing/mock";
import { providerSubscription } from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import { stripeClientRuntime } from "#shared/stripe/runtime.ts";
import type {
  StripeCheckoutSession,
  StripeInvoicePayments,
} from "#shared/stripe/schemas.ts";
import { stripeApi } from "#shared/stripe.ts";
import { stripePaymentProvider } from "#shared/stripe-provider.ts";
import {
  type RecurringInterval,
  type SubscriptionStart,
  SubscriptionStatusSchema,
} from "#shared/subscriptions/plan.ts";
import type { TaxPolicy } from "#shared/tax/types.ts";
import { roundedRatio } from "#test/shared/rounded-ratio.ts";
import { intentOf, item } from "./checkout-admission.ts";

type CheckoutReply = {
  invoiceId?: string;
  sessionSubscription?: string;
  subscription?: Partial<SubscriptionStart>;
};

export type CheckoutCase = {
  scenario: string;
  index: number;
  interval: RecurringInterval;
  now: string;
  next: string;
  policy: TaxPolicy;
  start: SubscriptionStart;
  quantity: number;
  price: number;
};

/** Each UTC start has its interval and literal next charge, without Temporal.
 * The order sets each scenario number, so this is a list and not a record. */
/* jscpd:ignore-start -- a list of strings, not code */
const dates: readonly (readonly [
  now: string,
  interval: RecurringInterval,
  next: string,
])[] = [
  ["2026-12-28T10:15:00Z", "week", "2027-01-04T10:15:00Z"],
  ["2026-01-31T10:15:00Z", "month", "2026-02-28T10:15:00Z"],
  ["2024-01-31T10:15:00Z", "month", "2024-02-29T10:15:00Z"],
  ["2024-02-29T10:15:00Z", "year", "2025-02-28T10:15:00Z"],
  ["2026-12-31T10:15:00Z", "month", "2027-01-31T10:15:00Z"],
];
/* jscpd:ignore-end */
const policies: readonly TaxPolicy[] = [
  { mode: "none" },
  { mode: "add_to_total", rateBasisPoints: 2000 },
  { mode: "calculate_from_total", rateBasisPoints: 2000 },
  { mode: "add_to_total", rateBasisPoints: 0 },
  { mode: "calculate_from_total", rateBasisPoints: 10000 },
];

export const expectedCharge = (net: number, policy: TaxPolicy): number =>
  policy.mode === "add_to_total"
    ? net +
      Number(roundedRatio(BigInt(net) * BigInt(policy.rateBasisPoints), 10000n))
    : net;

export const checkoutCases = (): CheckoutCase[] =>
  dates
    .flatMap(([now, interval, next]) =>
      SubscriptionStatusSchema.options.map((status) => ({
        interval,
        next,
        now,
        status,
      })),
    )
    .map(({ interval, next, now, status }, offset) => {
      const policy = requireValue(
        policies[offset % policies.length],
        "Checkout has no tax domain",
      );
      const index = offset + 1;
      const quantity = (index % 2) + 1;
      const price = index % 3 === 0 ? 3 : 501;
      return {
        index,
        interval,
        next,
        now,
        policy,
        price,
        quantity,
        scenario: `checkout-${index}`,
        start: {
          amount: expectedCharge(price * quantity, policy),
          id: `sub_model_${index}`,
          interval,
          listingId: index * 10 + 1,
          status,
        },
      };
    });

const onlyRequest = <Input>(calls: readonly { args: readonly [Input] }[]) => {
  assertEquals(calls.length, 1);
  return requireValue(calls[0], "Missing Stripe request").args[0];
};

export const observeCheckout = async (
  example: CheckoutCase,
  reply: CheckoutReply = {},
) => {
  const { index, interval, now, policy, quantity, price, start } = example;
  const firstInvoice = `in_first_${index}`;
  const sessionId = `cs_model_${index}`;
  const session: StripeCheckoutSession = {
    amount_total: 1000 * quantity + 137,
    created: Date.parse(now) / 1000,
    currency: "gbp",
    id: sessionId,
    invoice: firstInvoice,
    metadata: {
      email: "model@example.invalid",
      items: `[{"e":${start.listingId},"q":${quantity},"p":${1000 * quantity}}]`,
      name: "Synthetic member",
    },
    mode: "subscription",
    payment_intent: null,
    payment_status: "paid",
    status: "complete",
    subscription: reply.sessionSubscription ?? start.id,
    url: "https://example.invalid/checkout",
  };
  const invoice: StripeInvoicePayments = {
    id: reply.invoiceId ?? firstInvoice,
    payments: {
      data: [
        {
          payment: { payment_intent: "pi_unpaid", type: "payment_intent" },
          status: "open",
        },
        {
          payment: { payment_intent: null, type: "charge" },
          status: "paid",
        },
        {
          payment: {
            payment_intent: `pi_first_${index}`,
            type: "payment_intent",
          },
          status: "paid",
        },
      ],
    },
  };
  const client = stripeClientRuntime.create("sk_test_subscription_models");
  using create = stub(client.checkout.sessions, "create", async () => session);
  using sessionRead = stub(
    client.checkout.sessions,
    "retrieve",
    async () => session,
  );
  using invoiceRead = stub(
    client.invoices,
    "retrieveWithPayments",
    async () => invoice,
  );
  using subscriptionRead = stub(
    client.subscriptions,
    "retrieve",
    async (id) => {
      assertEquals(id, session.subscription);
      return providerSubscription({ ...start, ...reply.subscription });
    },
  );
  using _now = stub(Date, "now", () => Date.parse(now));
  using _get = stub(stripeClientRuntime, "get", async () => client);
  using _run = stub(
    stripeClientRuntime,
    "runCheckout",
    async (run) => await run(client),
  );
  const intent = {
    ...intentOf([
      {
        ...item,
        listingId: start.listingId,
        quantity,
        recurring: { interval, price },
      },
      {
        ...item,
        listingId: start.listingId + 1,
        name: "Model ordinary ticket",
        quantity: 1,
        recurring: undefined,
        slug: "model-ordinary",
        unitPrice: 137,
      },
    ]),
    taxPolicy: policy,
  };
  // This executes the production request composer, not a copy of its params.
  await stripeApi.createCheckoutSession(intent, "https://example.invalid");
  const params = onlyRequest(create.calls);
  const observed = await stripePaymentProvider.retrieveSession(sessionId);
  assert(
    observed !== null &&
      "id" in observed &&
      observed.subscription !== undefined,
    "Checkout supplied no observed subscription",
  );
  const recurring = params.line_items.filter(
    (line) => line.price_data.recurring !== undefined,
  );
  const once = params.line_items.filter(
    (line) => line.price_data.recurring === undefined,
  );
  const [initial, ordinary] = once;
  assert(
    initial !== undefined && ordinary !== undefined,
    "Checkout supplied incomplete one-time lines",
  );
  const [line] = recurring;
  assert(
    line?.price_data.recurring !== undefined &&
      params.subscription_data !== undefined,
    "Checkout supplied no recurring request",
  );
  return {
    example,
    request: {
      initialQuantity: initial.quantity,
      interval: line.price_data.recurring.interval,
      invoiceRead: onlyRequest(invoiceRead.calls),
      metadataListing: Number(params.subscription_data.metadata.listing_id),
      mode: params.mode,
      oneTimeAmount: once.reduce(
        (sum, entry) => sum + entry.quantity * entry.price_data.unit_amount,
        0,
      ),
      oneTimeLines: once.length,
      ordinaryInitial: ordinary.quantity * ordinary.price_data.unit_amount,
      paymentReference: observed.paymentReference,
      recurringAmount: line.price_data.unit_amount,
      recurringLines: recurring.length,
      recurringQuantity: line.quantity,
      session: observed.id,
      sessionRead: onlyRequest(sessionRead.calls),
      subscribedInitial: initial.quantity * initial.price_data.unit_amount,
      subscriptionRead: onlyRequest(subscriptionRead.calls),
      trialEnd: params.subscription_data.trial_end,
    },
    start: observed.subscription,
  };
};

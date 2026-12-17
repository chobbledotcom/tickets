/**
 * Pure Stripe wire-payload builders shared across black-box fake Stripe,
 * unit/integration fixtures, and webhook stubs. Holds no runtime imports from
 * `src/` so `test/blackbox/` stays free of app internals.
 */

import type {
  StripeCheckoutSession,
  StripeInvoicePayments,
  StripePaidInvoice,
  StripeRefund,
  StripeSubscription,
} from "#shared/stripe/schemas.ts";

type StripeFixture<Reply> = (overrides?: Partial<Reply>) => Reply;

/** A complete checkout-session response with per-test fields overridden. */
export const stripeCheckoutSession: StripeFixture<StripeCheckoutSession> = (
  overrides = {},
) => ({
  amount_total: 1000,
  created: 123,
  currency: "gbp",
  id: "cs_test",
  invoice: null,
  metadata: {},
  mode: "payment",
  payment_intent: "pi_test",
  payment_status: "paid",
  status: "complete",
  subscription: null,
  url: "https://checkout.stripe.com/c/pay/cs_test",
  ...overrides,
});

/** The one recurring item of a subscription. */
export const subscriptionItems = (
  interval: "week" | "month" | "year",
  unitAmount: number,
  quantity: number,
): StripeSubscription["items"] => ({
  data: [
    { price: { recurring: { interval }, unit_amount: unitAmount }, quantity },
  ],
});

/** A subscription answer with per-test fields overridden. */
export const stripeSubscription: StripeFixture<StripeSubscription> = (
  overrides = {},
) => ({
  id: "sub_test",
  items: subscriptionItems("month", 500, 1),
  metadata: { listing_id: "1" },
  status: "trialing",
  ...overrides,
});

/** The first invoice of a subscription checkout, paid by `paidBy`. */
export const stripeFirstInvoice = (
  paidBy = "pi_first",
  id = "in_first",
): StripeInvoicePayments => ({
  id,
  payments: {
    data: [
      {
        payment: { payment_intent: paidBy, type: "payment_intent" },
        status: "paid",
      },
    ],
  },
});

/** One paid renewal invoice, paid on 1 March 2026. */
export const stripePaidInvoice: StripeFixture<StripePaidInvoice> = (
  overrides = {},
) => ({
  amount_paid: 600,
  billing_reason: "subscription_cycle",
  currency: "gbp",
  id: "in_renewal",
  status_transitions: { paid_at: 1_772_323_200 },
  ...overrides,
});

/** A complete Stripe refund answer with per-test fields overridden. */
export const stripeRefund: StripeFixture<StripeRefund> = (overrides = {}) => ({
  amount: 1000,
  currency: "gbp",
  id: "re_1",
  payment_intent: "pi_1",
  status: "succeeded",
  ...overrides,
});

/** A Stripe payment intent whose charge states its money, as the refund guard
 * reads it. `returned` says how much has already gone back. */
export const stripeIntentWithCharge = (
  returned = 0,
  captured = 1000,
  id = "pi_1",
): {
  id: string;
  latest_charge: {
    amount_captured: number;
    amount_refunded: number;
    captured: boolean;
    currency: string;
    paid: boolean;
    status: "succeeded";
  };
} => ({
  id,
  latest_charge: {
    amount_captured: captured,
    amount_refunded: returned,
    captured: true,
    currency: "gbp",
    paid: true,
    status: "succeeded",
  },
});

/** A JSON error response in Stripe's standard error envelope. */
export const stripeErrorResponse = (
  message: string,
  status = 400,
  type = "invalid_request_error",
): Response => Response.json({ error: { message, type } }, { status });

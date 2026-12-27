import type * as v from "valibot";
import type { RecurringInterval } from "#features/subscriptions/plan.ts";
import type {
  STRIPE_CHECKOUT_EVENTS,
  SubscriptionWebhookEvent,
} from "#shared/stripe/webhook-events.ts";
import type { StripeFormValue } from "./form.ts";
import {
  createStripeRequest,
  type StripeClientConfig,
  type StripeRequestOptions,
} from "./request.ts";
import {
  type StripeBalance,
  StripeBalanceSchema,
  type StripeCheckoutSession,
  StripeCheckoutSessionSchema,
  type StripeCreatedWebhookEndpoint,
  StripeCreatedWebhookEndpointSchema,
  type StripeDeletedWebhookEndpoint,
  StripeDeletedWebhookEndpointSchema,
  type StripeExpandedPaymentIntent,
  StripeExpandedPaymentIntentSchema,
  type StripeInvoicePayments,
  StripeInvoicePaymentsSchema,
  type StripePaidInvoice,
  StripePaidInvoiceListSchema,
  type StripeRefund,
  StripeRefundSchema,
  type StripeSubscription,
  StripeSubscriptionSchema,
  type StripeWebhookEndpointList,
  StripeWebhookEndpointListSchema,
} from "./schemas.ts";

type StripeRetryOptions = Pick<StripeRequestOptions, "maxNetworkRetries">;

interface StripeProductDataParams
  extends Readonly<Record<string, StripeFormValue>> {
  description?: string;
  name: string;
}

interface StripePriceDataParams
  extends Readonly<Record<string, StripeFormValue>> {
  currency: string;
  product_data: StripeProductDataParams;
  recurring?: {
    interval: RecurringInterval;
  };
  unit_amount: number;
}

/** @unread-fields provider-input: createStripeRequest serialises this request. */
export interface StripeCheckoutLineItemParams
  extends Readonly<Record<string, StripeFormValue>> {
  price_data: StripePriceDataParams;
  quantity: number;
}

/** @unread-fields provider-input: createStripeRequest serialises the complete
 *  Stripe checkout session request. */
export interface StripeCheckoutSessionCreateParams {
  cancel_url: string;
  customer_email?: string;
  /** When the session stops taking payment, as unix seconds. Stripe accepts
   *  30 minutes to 24 hours from creation. */
  expires_at: number;
  line_items: readonly StripeCheckoutLineItemParams[];
  metadata: Readonly<Record<string, string>>;
  mode: "payment" | "subscription";
  payment_method_types: readonly ["card"];
  /** Only in subscription mode. The trial holds the recurring price back
   *  for one period, while the one-time lines charge at once. */
  subscription_data?: {
    metadata: Readonly<Record<string, string>>;
    trial_end: number;
  };
  success_url: string;
}

/** A delivery name that Stripe will send to a webhook endpoint. */
type StripeWebhookEventName =
  | (typeof STRIPE_CHECKOUT_EVENTS)[number]
  | SubscriptionWebhookEvent;

/** @unread-fields provider-input: createStripeRequest serialises the complete
 *  Stripe webhook endpoint request. */
export interface StripeWebhookEndpointCreateParams {
  api_version: string;
  /** Every delivery the site acts on, so a name Stripe does not send stops
   *  the type check where the endpoint is set up. */
  enabled_events: readonly [
    StripeWebhookEventName,
    ...StripeWebhookEventName[],
  ];
  url: string;
}

interface StripeRefundCreateParams
  extends Readonly<Record<string, StripeFormValue>> {
  amount: number;
  payment_intent: string;
}

export interface StripeClient {
  balance: { retrieve: () => Promise<StripeBalance> };
  checkout: {
    sessions: {
      create: (
        params: StripeCheckoutSessionCreateParams,
      ) => Promise<StripeCheckoutSession>;
      retrieve: (id: string) => Promise<StripeCheckoutSession>;
    };
  };
  invoices: {
    /** Up to 100 paid invoices of one subscription, newest first. */
    listPaid: (subscription: string) => Promise<readonly StripePaidInvoice[]>;
    retrieveWithPayments: (id: string) => Promise<StripeInvoicePayments>;
  };
  paymentIntents: {
    retrieveWithLatestCharge: (
      id: string,
      options?: StripeRetryOptions,
    ) => Promise<StripeExpandedPaymentIntent>;
  };
  refunds: {
    /** @unread-fields provider-input: createStripeRequest serialises the
     *  complete Stripe refund request. */
    create: (
      params: StripeRefundCreateParams,
      idempotencyKey?: string,
      options?: StripeRetryOptions,
    ) => Promise<StripeRefund>;
  };
  subscriptions: {
    /** Cancel at once, with no refund and no final invoice. */
    cancel: (id: string) => Promise<StripeSubscription>;
    retrieve: (id: string) => Promise<StripeSubscription>;
  };
  webhookEndpoints: {
    create: (
      params: StripeWebhookEndpointCreateParams,
    ) => Promise<StripeCreatedWebhookEndpoint>;
    del: (id: string) => Promise<StripeDeletedWebhookEndpoint>;
    list: (startingAfter?: string) => Promise<StripeWebhookEndpointList>;
  };
}

/** The subscription reads ask once. Each caller asks again on its own: the
 * scheduled check on its next pass, and a checkout on the next delivery. A
 * retry inside the call also spends calls that the check does not declare. */
const ASK_ONCE: StripeRetryOptions = { maxNetworkRetries: 0 };

/** Build the small Stripe API surface used by ticket payments. */
export const createStripeClient = (
  secretKey: string,
  config: StripeClientConfig = {},
): StripeClient => {
  const call = createStripeRequest(secretKey, config);
  const idPath = (resource: string, id: string): string =>
    `/v1/${resource}/${encodeURIComponent(id)}`;
  /** One resource's read (or delete) by id: `GET` or `DELETE` on the
   * resource's id path, shaped by the schema. */
  const oneById =
    <Schema extends v.GenericSchema>(
      method: "GET" | "DELETE",
      resource: string,
      schema: Schema,
      params: Record<string, StripeFormValue> = {},
      options?: StripeRetryOptions,
    ) =>
    (id: string): Promise<v.InferOutput<Schema>> =>
      call(method, idPath(resource, id), params, schema, options);

  return {
    balance: {
      retrieve: () => call("GET", "/v1/balance", {}, StripeBalanceSchema),
    },
    checkout: {
      sessions: {
        create: (params) =>
          call(
            "POST",
            "/v1/checkout/sessions",
            { ...params },
            StripeCheckoutSessionSchema,
          ),
        retrieve: oneById(
          "GET",
          "checkout/sessions",
          StripeCheckoutSessionSchema,
        ),
      },
    },
    invoices: {
      listPaid: async (subscription) =>
        (
          await call(
            "GET",
            "/v1/invoices",
            { limit: 100, status: "paid", subscription },
            StripePaidInvoiceListSchema,
            ASK_ONCE,
          )
        ).data,
      retrieveWithPayments: oneById(
        "GET",
        "invoices",
        StripeInvoicePaymentsSchema,
        { expand: ["payments"] },
        ASK_ONCE,
      ),
    },
    paymentIntents: {
      retrieveWithLatestCharge: (id, options) =>
        call(
          "GET",
          idPath("payment_intents", id),
          { expand: ["latest_charge"] },
          StripeExpandedPaymentIntentSchema,
          options,
        ),
    },
    refunds: {
      create: (params, idempotencyKey, options) =>
        call("POST", "/v1/refunds", params, StripeRefundSchema, {
          ...options,
          idempotencyKey,
        }),
    },
    subscriptions: {
      cancel: oneById("DELETE", "subscriptions", StripeSubscriptionSchema),
      retrieve: oneById(
        "GET",
        "subscriptions",
        StripeSubscriptionSchema,
        {},
        ASK_ONCE,
      ),
    },
    webhookEndpoints: {
      create: (params) =>
        call(
          "POST",
          "/v1/webhook_endpoints",
          { ...params },
          StripeCreatedWebhookEndpointSchema,
        ),
      del: oneById(
        "DELETE",
        "webhook_endpoints",
        StripeDeletedWebhookEndpointSchema,
      ),
      list: (startingAfter) =>
        call(
          "GET",
          "/v1/webhook_endpoints",
          { limit: 100, starting_after: startingAfter },
          StripeWebhookEndpointListSchema,
        ),
    },
  };
};

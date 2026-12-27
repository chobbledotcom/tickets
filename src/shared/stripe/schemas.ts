// effects: pure
import * as v from "valibot";
import {
  RecurringIntervalSchema,
  SubscriptionStatusSchema,
} from "#features/subscriptions/plan.ts";
import { ResourceIdSchema } from "#payment/resource-id.ts";
import {
  NonEmptyTextSchema,
  OptionalNullableStringSchema,
} from "#shared/validation/string.ts";

const NonEmptyNullableStringSchema = v.nullable(NonEmptyTextSchema);
const MetadataSchema = v.nullable(v.record(v.string(), v.string()));
const StripePaymentStatuses = [
  "no_payment_required",
  "paid",
  "unpaid",
] as const;
const StripePaymentStatusSchema = v.picklist(StripePaymentStatuses);

export type StripeCheckoutSession = {
  amount_total: number | null;
  created: number;
  /** Stripe always sends a currency on a real session. The schema leaves it
   *  optional so test payloads or future shapes without one still parse here.
   *  `validatedPaymentSession` then refuses the session because a missing
   *  currency never defaults to the site's. */
  currency?: string | null;
  id: string;
  metadata: Record<string, string> | null;
  mode: (typeof StripeSessionModes)[number];
  payment_intent: string | null;
  payment_status: (typeof StripePaymentStatuses)[number];
  /** `expired` names a session whose payment window closed. Stripe refuses
   *  payment on it, so it is a terminal non-payment. */
  status: (typeof StripeSessionStatuses)[number];
  /** The first invoice of a subscription-mode session. A later invoice of
   *  the same subscription is a renewal, never the checkout. */
  invoice: string | null;
  /** The subscription a completed subscription-mode session started. */
  subscription: string | null;
  url: string | null;
};

const StripeSessionModes = ["payment", "setup", "subscription"] as const;

const StripeSessionStatuses = ["complete", "expired", "open"] as const;

export const StripeCheckoutSessionSchema = v.object({
  amount_total: v.nullable(v.number()),
  created: v.number(),
  currency: OptionalNullableStringSchema,
  id: NonEmptyTextSchema,
  invoice: NonEmptyNullableStringSchema,
  metadata: MetadataSchema,
  mode: v.picklist(StripeSessionModes),
  payment_intent: NonEmptyNullableStringSchema,
  payment_status: StripePaymentStatusSchema,
  status: v.picklist(StripeSessionStatuses),
  subscription: NonEmptyNullableStringSchema,
  url: NonEmptyNullableStringSchema,
}) as v.GenericSchema<unknown, StripeCheckoutSession>;

/** A subscription. The site starts each subscription with one item, so the
 * item's price is the charge each period. */
export const StripeSubscriptionSchema = v.object({
  id: ResourceIdSchema,
  items: v.object({
    data: v.strictTuple([
      v.object({
        price: v.object({
          recurring: v.object({ interval: RecurringIntervalSchema }),
          unit_amount: v.number(),
        }),
        quantity: v.number(),
      }),
    ]),
  }),
  metadata: v.record(v.string(), v.string()),
  status: SubscriptionStatusSchema,
});

export type StripeSubscription = v.InferOutput<typeof StripeSubscriptionSchema>;

/** Any Stripe object whose id is checked against the asked resource id. */
export type StripeResource = { id: string };

/** One invoice with its payments. A paid entry names the intent that paid it. */
export type StripeInvoicePayments = StripeResource & {
  payments: {
    data: {
      payment: {
        payment_intent: string | null;
        type: string;
      };
      status: string;
    }[];
  };
};

export const StripeInvoicePaymentsSchema = v.object({
  id: ResourceIdSchema,
  payments: v.object({
    data: v.array(
      v.object({
        payment: v.object({
          payment_intent: v.optional(NonEmptyNullableStringSchema, null),
          type: v.string(),
        }),
        status: v.string(),
      }),
    ),
  }),
}) satisfies v.GenericSchema<unknown, StripeInvoicePayments>;

/** The paid invoices of one subscription, newest first. */
export const StripePaidInvoiceListSchema = v.object({
  data: v.array(
    v.object({
      amount_paid: v.number(),
      billing_reason: v.nullable(v.string()),
      currency: v.string(),
      id: ResourceIdSchema,
      status_transitions: v.object({ paid_at: v.number() }),
    }),
  ),
});

export type StripePaidInvoice = v.InferOutput<
  typeof StripePaidInvoiceListSchema
>["data"][number];

const StripeChargeStatuses = ["failed", "pending", "succeeded"] as const;
const StripeChargeStatusSchema = v.picklist(StripeChargeStatuses);

export type StripeExpandedPaymentIntent = StripeResource & {
  latest_charge: null | {
    amount_captured: number;
    amount_refunded: number;
    captured: boolean;
    currency: string;
    paid: boolean;
    status: (typeof StripeChargeStatuses)[number];
  };
};

/** The latest charge is expanded with its captured money and settled state.
 * The intended amount can exceed a partial capture, so it is not evidence of
 * how much can safely go back. */
export const StripeExpandedPaymentIntentSchema: v.GenericSchema<
  unknown,
  StripeExpandedPaymentIntent
> = v.object({
  id: NonEmptyTextSchema,
  latest_charge: v.nullable(
    v.object({
      amount_captured: v.number(),
      amount_refunded: v.number(),
      captured: v.boolean(),
      currency: NonEmptyTextSchema,
      paid: v.boolean(),
      status: StripeChargeStatusSchema,
    }),
  ),
});

const StripeRefundStatuses = [
  "canceled",
  "failed",
  "pending",
  "requires_action",
  "succeeded",
] as const;

export type StripeRefund = StripeResource & {
  amount: number;
  currency: string;
  payment_intent: string;
  status: (typeof StripeRefundStatuses)[number] | null;
};

export const StripeRefundSchema: v.GenericSchema<unknown, StripeRefund> =
  v.object({
    amount: v.number(),
    currency: NonEmptyTextSchema,
    id: ResourceIdSchema,
    payment_intent: ResourceIdSchema,
    status: v.nullable(v.picklist(StripeRefundStatuses)),
  });

export type StripeBalance = { livemode: boolean };

export const StripeBalanceSchema: v.GenericSchema<unknown, StripeBalance> =
  v.object({ livemode: v.boolean() });

const StripeWebhookEndpointStatuses = ["disabled", "enabled"] as const;

export type StripeWebhookEndpoint = {
  enabled_events: string[];
  id: string;
  status: (typeof StripeWebhookEndpointStatuses)[number];
  url: string;
};

export const StripeWebhookEndpointSchema: v.GenericSchema<
  unknown,
  StripeWebhookEndpoint
> = v.object({
  enabled_events: v.array(v.string()),
  id: NonEmptyTextSchema,
  status: v.picklist(StripeWebhookEndpointStatuses),
  url: NonEmptyTextSchema,
});

export type StripeCreatedWebhookEndpoint = {
  id: string;
  secret: string;
};

export const StripeCreatedWebhookEndpointSchema: v.GenericSchema<
  unknown,
  StripeCreatedWebhookEndpoint
> = v.object({
  id: NonEmptyTextSchema,
  secret: NonEmptyTextSchema,
});

export type StripeDeletedWebhookEndpoint = StripeResource & {
  /**
   * @unread-fields schema-driven: StripeDeletedWebhookEndpointSchema requires
   * deleted: true on delete responses.
   */
  deleted: true;
};

export const StripeDeletedWebhookEndpointSchema: v.GenericSchema<
  unknown,
  StripeDeletedWebhookEndpoint
> = v.object({
  deleted: v.literal(true),
  id: NonEmptyTextSchema,
});

export const StripeWebhookEndpointListSchema = v.object({
  data: v.array(StripeWebhookEndpointSchema),
  has_more: v.boolean(),
});

export type StripeWebhookEndpointList = v.InferOutput<
  typeof StripeWebhookEndpointListSchema
>;

export type StripeErrorFields = {
  error: {
    code?: string | undefined;
    message: string;
    type?: string | undefined;
  };
};

export const StripeErrorBodySchema: v.GenericSchema<
  unknown,
  StripeErrorFields
> = v.object({
  error: v.object({
    code: v.optional(v.string()),
    message: NonEmptyTextSchema,
    type: v.optional(v.string()),
  }),
});

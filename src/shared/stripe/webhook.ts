import type Stripe from "stripe";
import { settingsRead as settings } from "#db/settings/read.ts";
import { ErrorCode } from "#shared/logger.ts";
import type { WebhookEvent } from "#shared/payments.ts";
import type { SignatureParts } from "#shared/signed-webhook.ts";
import {
  type ProviderDelivery,
  type ProviderWebhookScheme,
  providerWebhookVerifier,
} from "#shared/webhook-verification.ts";

type HeaderPartResult =
  | { ok: true; key: string; value: string | null }
  | { ok: false; reason: string };

const readHeaderPart = (part: string): HeaderPartResult => {
  const separator = part.indexOf("=");
  const key = separator === -1 ? part : part.slice(0, separator);
  if (separator !== part.lastIndexOf("=")) {
    return {
      ok: false,
      reason: key === "t" ? "invalid timestamp" : "invalid signature",
    };
  }
  return {
    key,
    ok: true,
    value: separator === -1 ? null : part.slice(separator + 1),
  };
};

/** Read the `t` and `v1` entries of a Stripe-Signature header. The last `t`
 * wins, and a `v1` without a value is skipped. */
const stripeSignatureParts = ({
  signature,
}: ProviderDelivery): SignatureParts => {
  let timestamp: string | null = null;
  const signatures: string[] = [];
  for (const part of signature.split(",")) {
    const parsed = readHeaderPart(part);
    if (!parsed.ok) return parsed;
    const { key, value } = parsed;
    if (key === "t") {
      timestamp = value;
    } else if (key === "v1" && value) {
      signatures.push(value);
    }
  }
  return { ok: true, signatures, timestamp };
};

export type StripeWebhookEvent = WebhookEvent &
  Pick<Stripe.Event, "id" | "type">;

/** Stripe signs `<seconds>.<body>` and sends hex digests in the header. */
const stripeWebhookScheme: ProviderWebhookScheme = {
  encoding: "hex",
  errorCode: ErrorCode.STRIPE_SIGNATURE,
  message: ({ payload }, { seconds }) =>
    new TextEncoder().encode(`${seconds}.${payload}`),
  mismatchDetail: () => "mismatch",
  parts: stripeSignatureParts,
  secret: () => settings.stripe.webhookSecret,
  toleranceSeconds: 300,
  unconfigured: {
    detail: "webhook secret",
    error: "Webhook secret not configured",
  },
};

/** Verify a Stripe webhook signature with edge-compatible Web Crypto. */
export const verifyWebhookSignature =
  providerWebhookVerifier(stripeWebhookScheme);

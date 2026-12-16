import { settingsRead } from "#db/settings/read.ts";
import { collectItems, recordCell } from "#shared/fp-cells.ts";
import { ErrorCode } from "#shared/logger.ts";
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
  const state = recordCell<{
    failure: { ok: false; reason: string } | null;
    timestamp: string | null;
  }>({ failure: null, timestamp: null });
  const signatures = collectItems<string>((emit) => {
    for (const part of signature.split(",")) {
      const parsed = readHeaderPart(part);
      if (!parsed.ok) {
        state.patch({ failure: parsed });
        return;
      }
      const { key, value } = parsed;
      if (key === "t") {
        state.patch({ timestamp: value });
      } else if (key === "v1" && value) {
        emit(value);
      }
    }
  });
  const { failure, timestamp } = state.get();
  return failure ?? { ok: true, signatures, timestamp };
};

/** Stripe signs `<seconds>.<body>` and sends hex digests in the header. */
const stripeWebhookScheme: ProviderWebhookScheme = {
  encoding: "hex",
  errorCode: ErrorCode.STRIPE_SIGNATURE,
  message: ({ payload }, { seconds }) =>
    new TextEncoder().encode(`${seconds}.${payload}`),
  mismatchDetail: () => "mismatch",
  parts: stripeSignatureParts,
  secret: () => settingsRead.stripe.webhookSecret,
  toleranceSeconds: 300,
  unconfigured: {
    detail: "webhook secret",
    error: "Webhook secret not configured",
  },
};

/** Verify a Stripe webhook signature with edge-compatible Web Crypto. */
export const verifyWebhookSignature =
  providerWebhookVerifier(stripeWebhookScheme);

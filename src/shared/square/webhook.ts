import { concatBytes } from "#crypto/utils.ts";
import { settingsRead as settings } from "#db/settings/read.ts";
import { ErrorCode } from "#shared/logger.ts";
import {
  type ProviderDelivery,
  type ProviderWebhookScheme,
  providerWebhookVerifier,
} from "#shared/webhook-verification.ts";

const mismatchDetail = (
  { bytes, signature, url }: ProviderDelivery,
  expected: string,
): string =>
  `mismatch: notificationUrl=${url}, receivedLength=${signature.length}, expectedLength=${expected.length}, receivedPrefix=${signature.slice(
    0,
    8,
  )}..., expectedPrefix=${expected.slice(0, 8)}..., bodyLength=${bytes.length}`;

/** Square signs the registered notification URL followed by the original
 * request bytes, and sends one base64 digest. */
const squareWebhookScheme: ProviderWebhookScheme = {
  encoding: "base64",
  errorCode: ErrorCode.SQUARE_SIGNATURE,
  message: ({ bytes, url }) =>
    concatBytes([new TextEncoder().encode(url), bytes]),
  mismatchDetail,
  secret: () => settings.square.webhookSignatureKey,
  signature: ({ signature }) => signature,
  toleranceSeconds: null,
  unconfigured: {
    detail: "Square webhook signature key",
    error: "Webhook signature key not configured",
  },
};

/** Verify Square's HMAC over the registered URL and original request bytes. */
export const verifySquareWebhookSignature =
  providerWebhookVerifier(squareWebhookScheme);

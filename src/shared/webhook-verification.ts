import { bindFirst } from "#shared/fp-bind.ts";
import { ErrorCode, type ErrorCodeType, logError } from "#shared/logger.ts";
import { parseWebhookPayload } from "#shared/payment-helpers.ts";
import type { WebhookEvent, WebhookVerifyResult } from "#shared/payments.ts";
import {
  checkSignedWebhook,
  type RefusalFacts,
  type RefusalKind,
  type SignedWebhookRefusal,
  type SignedWebhookScheme,
} from "#shared/signed-webhook.ts";

/** What the payment webhook door hands each provider's verifier: the body as
 * text and as the bytes that arrived, the signature header, and the public
 * webhook URL. */
export type ProviderDelivery = {
  readonly bytes: Uint8Array;
  readonly payload: string;
  readonly signature: string;
  readonly url: string;
};

/** A payment provider's signed-webhook scheme, with the words its refusals
 * log: the code, the missing-secret line and answer, and the mismatch line. */
export type ProviderWebhookScheme = SignedWebhookScheme<ProviderDelivery> & {
  readonly errorCode: ErrorCodeType;
  readonly mismatchDetail: (
    delivery: ProviderDelivery,
    expected: string,
  ) => string;
  readonly unconfigured: { readonly detail: string; readonly error: string };
};

type RefusalLine = {
  readonly code: ErrorCodeType;
  readonly detail: string;
  readonly error: string;
};

const REFUSAL_LINES: {
  [K in RefusalKind]: (
    scheme: ProviderWebhookScheme,
    facts: RefusalFacts<K>,
    delivery: ProviderDelivery,
  ) => RefusalLine;
} = {
  malformed: (scheme, { reason }) => ({
    code: scheme.errorCode,
    detail: `invalid header: ${reason}`,
    error: "Invalid signature header format",
  }),
  mismatch: (scheme, { expected }, delivery) => ({
    code: scheme.errorCode,
    detail: scheme.mismatchDetail(delivery, expected),
    error: "Signature verification failed",
  }),
  stale: (scheme, { delta, toleranceSeconds }) => ({
    code: scheme.errorCode,
    detail: `timestamp out of tolerance delta=${delta}s tolerance=${toleranceSeconds}s`,
    error: "Timestamp outside tolerance window",
  }),
  unconfigured: ({ unconfigured: { detail, error } }) => ({
    code: ErrorCode.CONFIG_MISSING,
    detail,
    error,
  }),
};

const refusalLine = <Kind extends RefusalKind>(
  scheme: ProviderWebhookScheme,
  refusal: SignedWebhookRefusal<Kind>,
  delivery: ProviderDelivery,
): RefusalLine => REFUSAL_LINES[refusal.kind](scheme, refusal.facts, delivery);

/** A provider that signs its webhooks posts the event itself, so the body is
 *  the event — as long as it is an object at all. Anything else carries no
 *  fields to read, and every reader of a `WebhookEvent` reads fields off it. */
const signedWebhookEvent = (body: unknown): WebhookEvent | null =>
  typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as WebhookEvent)
    : null;

/** Refuse a delivery with its logged reason, or read the signed body as the
 * event. A body is read only after its signature matched. */
const verifyProviderWebhook = async (
  scheme: ProviderWebhookScheme,
  payload: string,
  signature: string,
  url: string,
  bytes: Uint8Array,
): Promise<WebhookVerifyResult> => {
  const delivery = { bytes, payload, signature, url };
  const check = await checkSignedWebhook(scheme, delivery);
  if (check.kind === "matched") {
    return parseWebhookPayload(payload, scheme.errorCode, signedWebhookEvent);
  }
  const { code, detail, error } = refusalLine(scheme, check, delivery);
  logError({ code, detail });
  return { error, valid: false };
};

/** The `verifyWebhookSignature` of a provider that signs its webhooks. */
export const providerWebhookVerifier = bindFirst(verifyProviderWebhook);

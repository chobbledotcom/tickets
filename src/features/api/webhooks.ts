/**
 * The success redirect and the webhook race each other, so both go through
 * two-phase locking. The first handler reserves the session under a DB lock,
 * creates the attendee, then finalizes. A later handler sees the reserved or
 * finalized session and returns the existing attendee.
 *
 * A session id alone can never create an attendee. The provider API confirms
 * the payment first.
 */

import {
  type CallbackOutcome,
  type ReadById,
  readSessionById,
  settlePaymentCallback,
} from "#routes/api/payment-callback.ts";
import { cancelPageResponse } from "#routes/api/payment-processing/cancel.ts";
import { failureDetail } from "#routes/api/payment-processing/refunds.ts";
import {
  answerRejectedSession,
  type RejectedCharge,
} from "#routes/api/payment-processing/rejected-target.ts";
import {
  paymentSessionErrorLogger,
  sessionNotFoundPage,
} from "#routes/api/payment-processing/session-errors.ts";
import { handlePaymentSuccess } from "#routes/api/payment-success.ts";
import type { PaymentFailureResult } from "#routes/api/webhook-types.ts";
import { paymentErrorResponse } from "#routes/payment-response.ts";
import { jsonResponse, plainResponse } from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import { getSearchParam } from "#routes/url.ts";
import { bindFirst, type KindAnswers } from "#shared/fp-bind.ts";
import {
  ErrorCode,
  type ErrorCodeType,
  logDebug,
  logError,
} from "#shared/logger.ts";
import {
  isCheckoutCompletedEvent,
  providerWebhook,
  WEBHOOK_SIGNATURE_HEADERS,
} from "#shared/payment-providers.ts";
import { getPaymentWebhookUrl } from "#shared/payment-webhook-url.ts";
import {
  type ExistingPaymentProvider,
  getPaymentProviderForExistingPayments,
  type ValidatedPaymentSession,
  type WebhookEvent,
} from "#shared/payments.ts";
import {
  recordSubscriptionDelivery,
  type SubscriptionDelivery,
} from "#shared/subscriptions/webhook.ts";

const getPaymentProviderOrLog = async (
  code: ErrorCodeType,
  detail: string,
  listingId?: number,
): Promise<ExistingPaymentProvider> => {
  const provider = await getPaymentProviderForExistingPayments();
  if (!provider) logError({ code, detail, listingId });
  return provider;
};

/** Wrap handler with session ID extraction */
const withSessionId =
  (handler: (sessionId: string) => Promise<Response>) =>
  (request: Request): Promise<Response> => {
    const sessionId = getSearchParam(request, "session_id");
    if (!sessionId) {
      logError({
        code: ErrorCode.PAYMENT_SESSION,
        detail: "Payment callback missing session_id parameter",
      });
    }
    return sessionId
      ? handler(sessionId)
      : Promise.resolve(paymentErrorResponse("Invalid payment callback"));
  };

/** Log a payment session error with cancel context prefix */
const logCancelError = paymentSessionErrorLogger("cancel");

/** A rejected charge answers the cancel page the way it answers the success
 * redirect: a buyer who cancelled can still land here on one. */
const cancelRejected = (outcome: RejectedCharge): Promise<Response> =>
  answerRejectedSession(outcome, logCancelError);

/** What the cancel page shows for each read. Any session the provider found,
 * paid or not, gets the cancel page: only a success callback books. */
const CANCEL_ANSWERS: KindAnswers<ReadById, Promise<Response>, string> = {
  found: ({ session }) => cancelPageResponse(session, logCancelError),
  no_provider: (_outcome, sessionId) => {
    logCancelError(`No provider configured (session=${sessionId})`);
    return paymentErrorResponse("Payment provider not configured");
  },
  rejected: cancelRejected,
  rejected_unsettled: cancelRejected,
  unrecognised: (_outcome, sessionId) =>
    sessionNotFoundPage(logCancelError, sessionId),
};

/**
 * Handle GET /payment/cancel (redirect after cancelled payment)
 *
 * No attendee cleanup needed - attendee is only created after successful payment.
 */
const handlePaymentCancel = withSessionId(async (sessionId) => {
  const read = await readSessionById(sessionId);
  return CANCEL_ANSWERS[read.kind](read as never, sessionId);
});

/**
 * =============================================================================
 * Payment Webhook Endpoint
 * =============================================================================
 * Handles listings directly from payment providers with signature verification.
 */

/** JSON response acknowledging a webhook listing.
 * Always returns 200 so payment providers don't retry — we've already
 * handled the outcome (logged, refunded, etc.). Error details are in the body. */
const webhookAckResponse = (extra?: Record<string, unknown>): Response =>
  jsonResponse({ received: true, ...extra });

/** The line an outcome worth recording writes to the owner's log. */
type WebhookRecord = {
  readonly detail: string;
  readonly listingId?: number | undefined;
};

/** The answer the provider gets, and the line an outcome worth recording
 * writes to the owner's log. Outcomes with no record are ordinary traffic. */
type WebhookAnswer = {
  readonly record?: WebhookRecord;
  readonly response: Response;
};

/** A session the provider resolved that is not paid: worth a line in the
 * log, where a plain "not yet" from the provider is not. */
const pendingAnswer = ({
  session,
}: {
  readonly session: ValidatedPaymentSession;
}): WebhookAnswer => ({
  record: {
    detail: `Webhook session not yet paid (status=${session.paymentStatus})`,
  },
  response: webhookAckResponse({ status: "pending" }),
});

const retryAnswer = (): WebhookAnswer => ({
  response: plainResponse("Payment verification failed", 503),
});

const rejectedRecord = ({
  receipt,
  rejection,
}: RejectedCharge): WebhookRecord => ({
  detail: `Webhook session rejected as ${rejection.reason} (refunded: ${receipt.refunded})`,
});

/** What the engine said about a booking it did not book. */
type NotBooked = {
  readonly listingId: number | undefined;
  readonly result: PaymentFailureResult;
};

const engineRecord = ({ listingId, result }: NotBooked): WebhookRecord => ({
  detail: failureDetail(result),
  listingId,
});

/** The engine held the booking or left money owing, so the provider must
 * tell us again. */
const engineRetryAnswer = (
  status: number,
  outcome: NotBooked,
): WebhookAnswer => ({
  record: engineRecord(outcome),
  response: plainResponse(outcome.result.error, status),
});
const engineRetry = bindFirst(engineRetryAnswer);

/** Turn what a callback amounted to into the answer the provider gets.
 *
 * A 200 is terminal — the provider stops telling us — so it is only ever
 * given where nothing is left owing. Anything still owed, or still unknown,
 * answers 503 or 409 so the provider tells us again.
 */
const WEBHOOK_ANSWERS: KindAnswers<CallbackOutcome, WebhookAnswer, undefined> =
  {
    booked: () => ({ response: webhookAckResponse({ processed: true }) }),
    failed: pendingAnswer,
    held: engineRetry(409),
    not_yet: () => ({ response: webhookAckResponse({ status: "pending" }) }),
    refused: retryAnswer,
    rejected: (outcome) => ({
      record: rejectedRecord(outcome),
      response: webhookAckResponse({ error: "rejected", processed: false }),
    }),
    rejected_unsettled: (outcome) => ({
      record: rejectedRecord(outcome),
      response: plainResponse("Refund failed", 503),
    }),
    settled: (outcome) => ({
      record: engineRecord(outcome),
      response: webhookAckResponse({
        error: outcome.result.error,
        processed: false,
      }),
    }),
    unpaid: pendingAnswer,
    unreadable: retryAnswer,
    unrecognised: () => ({ response: webhookAckResponse() }),
    unsettled: engineRetry(503),
    unverifiable: () => ({ response: webhookAckResponse() }),
  };

/** The answer a subscription delivery gets. Only a read that Stripe did not
 * answer is retried: a second delivery cannot change any other outcome. */
const SUBSCRIPTION_RESPONSES: Record<
  Exclude<SubscriptionDelivery["kind"], "not_a_subscription">,
  () => Response
> = {
  no_live_row: () => webhookAckResponse(),
  recorded: () => webhookAckResponse({ processed: true }),
  refused: () => webhookAckResponse(),
  retry: () => plainResponse("Subscription could not be read", 503),
};

/** What each subscription answer is called in the debug log. */
const SUBSCRIPTION_NOTES: Record<
  Exclude<SubscriptionDelivery["kind"], "not_a_subscription">,
  string
> = {
  no_live_row: "Ignoring a delivery for a subscription with no live row",
  recorded: "Stored what Stripe reported for a subscription",
  refused: "Acknowledging a delivery whose subscription Stripe refused",
  retry: "Refusing a subscription delivery retryably",
};

/** Give a callback outcome its answer, writing its log line and the console
 * note that goes with it. */
const answerCallback = (outcome: CallbackOutcome): Response => {
  const answer = WEBHOOK_ANSWERS[outcome.kind](outcome as never, undefined);
  if (answer.record) {
    logError({ code: ErrorCode.PAYMENT_SESSION, ...answer.record });
  }
  logDebug("Webhook", CALLBACK_NOTES[outcome.kind]);
  return answer.response;
};

/** What each answer is called in the debug log. Fixed words: a forged or
 * unreadable callback must not learn why it was refused. */
/* jscpd:ignore-start -- static data, not code */
const CALLBACK_NOTES: Record<CallbackOutcome["kind"], string> = {
  booked: "Payment callback booked",
  failed: "Waiting for a completed payment",
  held: "Payment callback is being processed elsewhere",
  not_yet: "Waiting for a completed payment",
  refused: "Refused a payment callback retryably",
  rejected: "Payment callback settled without a booking",
  rejected_unsettled: "Payment callback left money unaccounted for",
  settled: "Payment callback settled without a booking",
  unpaid: "Waiting for a completed payment",
  unreadable: "Refusing an unreadable signed booking retryably",
  unrecognised: "Ignoring webhook for unrecognized payment session",
  unsettled: "Payment callback left money unaccounted for",
  unverifiable: "Ignoring webhook for unverifiable session",
};
/* jscpd:ignore-end */

/** Detect which provider sent the webhook based on request headers. Reads the
 * signature header of each provider that signs its webhooks (per the shared
 * registry) and returns the first one present. */
const getWebhookSignatureHeader = (request: Request): string | null =>
  WEBHOOK_SIGNATURE_HEADERS.map((header) => request.headers.get(header)).find(
    Boolean,
  ) ?? null;

/**
 * Authenticate an incoming webhook: resolve the provider, require the signature
 * header when the provider needs one, and verify signature/payload integrity.
 * Returns the verified listing + provider on success, or a Response to short-
 * circuit the request on failure.
 */
const authenticateWebhook = async (
  request: Request,
  payload: string,
  payloadBytes: Uint8Array,
): Promise<
  | Response
  | {
      provider: NonNullable<ExistingPaymentProvider>;
      listing: WebhookEvent;
    }
> => {
  const provider = await getPaymentProviderOrLog(
    ErrorCode.PAYMENT_SESSION,
    "Webhook received but payment provider not configured",
  );
  if (!provider) {
    logDebug("Webhook", "Rejected webhook: payment provider not configured");
    return plainResponse("Payment provider not configured", 400);
  }

  const signature = getWebhookSignatureHeader(request) ?? "";
  if (providerWebhook(provider.type) !== null && !signature) {
    logError({
      code: ErrorCode.PAYMENT_SESSION,
      detail: "Webhook missing signature header",
    });
    logDebug("Webhook", "Rejected webhook: missing signature");
    return plainResponse("Missing signature", 400);
  }

  // Use the public-facing domain for signature verification. Square signs the
  // webhook using the exact notification URL from the subscription, which is the
  // public https:// URL. Deriving from request.url fails behind CDNs that
  // terminate TLS (the edge runtime sees http:// instead of https://).
  const webhookUrl = getPaymentWebhookUrl();
  const verification = await provider.verifyWebhookSignature(
    payload,
    signature,
    webhookUrl,
    payloadBytes,
  );
  if (!verification.valid) {
    logError({
      code: ErrorCode.PAYMENT_SIGNATURE,
      detail: `Webhook signature verification failed: ${verification.error}`,
    });
    logDebug("Webhook", "Rejected webhook: signature verification failed");
    return plainResponse(verification.error, 400);
  }

  return { listing: verification.listing, provider };
};

/**
 * Handle POST /payment/webhook (payment provider webhook endpoint)
 *
 * Receives listings directly from the payment provider with signature verification.
 * Primary handler for payment completion - more reliable than redirects.
 */
const handlePaymentWebhook = async (request: Request): Promise<Response> => {
  // Read raw body bytes FIRST, before any async work. The Bunny Edge runtime
  // can garbage-collect the underlying request body resource during awaits
  // (e.g. dynamic imports in getPaymentProviderForExistingPayments), causing "BadResource:
  // Cannot read body as underlying resource unavailable" errors.
  const payloadBytes = new Uint8Array(await request.arrayBuffer());
  const payload = new TextDecoder().decode(payloadBytes);

  const auth = await authenticateWebhook(request, payload, payloadBytes);
  if (auth instanceof Response) return auth;
  const { provider, listing } = auth;

  // A subscription delivery records what Stripe reports now. Its read is the
  // only thing that can leave work owing, so only an unanswered read is
  // retried.
  const delivery = await recordSubscriptionDelivery(listing);
  if (delivery.kind !== "not_a_subscription") {
    logDebug("Webhook", SUBSCRIPTION_NOTES[delivery.kind]);
    return SUBSCRIPTION_RESPONSES[delivery.kind]();
  }

  // Only handle checkout completed listings
  if (!isCheckoutCompletedEvent(provider.type, listing.type)) {
    // Acknowledge other listings without processing
    return webhookAckResponse();
  }

  // Delegate session extraction to the provider — each provider knows how to
  // resolve a session from its own webhook listing structure — then settle it
  // through the engine the SumUp recovery task also runs.
  return answerCallback(
    await settlePaymentCallback(await provider.resolveWebhookSession(listing)),
  );
};

/** Payment routes definition */
const paymentRoutes = defineRoutes({
  "GET /payment/cancel": handlePaymentCancel,
  "GET /payment/success": handlePaymentSuccess,
  "POST /payment/webhook": handlePaymentWebhook,
});

/**
 * Route payment requests
 */
export const routePayment = createRouter(paymentRoutes);

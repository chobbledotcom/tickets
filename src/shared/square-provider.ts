/**
 * Square implementation of the PaymentProvider interface, over square.ts.
 *
 * Square has no checkout session, so a Payment Link's order id stands in as our
 * session id throughout.
 */

import { makeCreateCheckoutSession } from "#payment/checkout-session.ts";
import {
  mapProviderReader,
  PaymentReadError,
  type ProviderRead,
} from "#payment/provider-read.ts";
import { keyedRefund } from "#payment/refund-provider-authorization.ts";
import { type ChargeMoney, chargeMoneyRead } from "#payment/resources.ts";
import { validatedPaymentSession } from "#payment/validated-session.ts";
import { logDebug } from "#shared/logger.ts";
import { toCanonicalIso } from "#shared/payment-helpers.ts";
import { parsePriceProof } from "#shared/payment-signature.ts";
import type {
  PaymentProvider,
  RetrieveSessionResult,
  SessionMetadata,
  WebhookEvent,
  WebhookSessionResult,
} from "#shared/payments.ts";
import {
  extractSessionMetadata,
  hasRequiredSessionMetadata,
} from "#shared/session-metadata.ts";
import { squareApi } from "#shared/square/api.ts";
import {
  isSquarePaymentStatus,
  type SquarePaymentStatus,
} from "#shared/square/payment-outcomes.ts";
import { verifySquareWebhookSignature } from "#shared/square/webhook.ts";
import type {
  SquareMoney,
  SquareOrder,
  SquarePayment,
} from "#shared/square/wire.ts";

/** How much of a Square payment went back. A payment with nothing returned
 *  carries no refunded total, and that absence is a stated zero. Money back
 *  against a charge with no stated amount cannot be accounted for, so return
 *  null. Treating it as zero tells the guard the buyer is still owed it. */
const squareMoneyReturned = (
  refunded: SquareMoney | undefined,
  captured: SquareMoney | undefined,
): bigint | null => {
  if (refunded === undefined) return 0n;
  if (captured === undefined) return null;
  return refunded.amount;
};

/** A missing payment is a genuine unpaid answer outside a completed webhook.
 * Any failed read remains loud so the request can be retried. */
const sessionPayment = async (
  paymentReference: string,
): Promise<SquarePayment | null> => {
  if (!paymentReference) return null;
  const read = await squareApi.readPayment(paymentReference);
  if (read.status === "found") return read.resource;
  if (read.status === "missing") return null;
  throw new PaymentReadError(
    `Square payment could not be read (${read.status}:${read.reason})`,
  );
};

type SquareWebhookPayment =
  | {
      readonly kind: "not_completed";
      readonly status: Exclude<SquarePaymentStatus, "COMPLETED">;
    }
  | {
      readonly id: string;
      readonly kind: "completed";
      readonly orderId: string;
    };

const webhookPaymentObject = (
  object: Record<string, unknown>,
): Record<string, unknown> => {
  const nested = object.payment;
  if (typeof nested === "object" && nested !== null) {
    return nested as Record<string, unknown>;
  }
  return object;
};

const nonEmptyTextOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const minorUnitNumber = (amount: bigint | null | undefined): number | null =>
  typeof amount === "bigint" ? Number(amount) : null;

const webhookPayment = (listing: WebhookEvent): SquareWebhookPayment => {
  const object = listing.data.object;
  const payment = webhookPaymentObject(object);
  const id = nonEmptyTextOrNull(payment.id);
  const status = nonEmptyTextOrNull(payment.status);
  const orderId = nonEmptyTextOrNull(payment.order_id);
  if (id === null) {
    throw new PaymentReadError("Square payment webhook is missing id");
  }
  if (status === null) {
    throw new PaymentReadError("Square payment webhook is missing status");
  }
  if (!isSquarePaymentStatus(status)) {
    throw new PaymentReadError(
      `Square payment webhook has unknown status: ${status}`,
    );
  }
  if (status !== "COMPLETED") return { kind: "not_completed", status };
  if (orderId === null) {
    throw new PaymentReadError("Completed Square payment is missing order id");
  }
  return { id, kind: "completed", orderId };
};

const readSessionOrder = async (
  sessionId: string,
  paidPaymentId: string | undefined,
): Promise<SquareOrder | null> => {
  const read = await squareApi.readOrder(sessionId);
  if (read.status === "missing") {
    // A webhook naming a completed payment proves the order exists. A missing
    // read is Square lagging, not a stranger's order — the same window
    // readOrderPayment refuses below. Throw so the webhook retries: returning
    // null ends redelivery and leaves the buyer charged with no booking.
    // Without a completed payment, missing really is "not one of ours".
    if (paidPaymentId) {
      throw new PaymentReadError(
        "Square order is not readable yet for a completed payment",
      );
    }
    logDebug("Square", "Square order not found");
    return null;
  }
  if (read.status !== "found") {
    throw new PaymentReadError(
      `Square order could not be read (${read.status}:${read.reason})`,
    );
  }
  return read.resource;
};

type SquareOrderMetadata =
  | { kind: "ours"; metadata: SessionMetadata }
  | { kind: "foreign" }
  | { kind: "malformed" };

/** Distinguish ordinary Square orders from damaged app checkouts. Contact
 * field names are common to unrelated orders. The `_origin` field is the app
 * marker and stays recognisable when the site's domain changes. */
const classifyOrderMetadata = (
  metadata: SquareOrder["metadata"],
  requirePriceProof: boolean,
): SquareOrderMetadata => {
  if (
    hasRequiredSessionMetadata(metadata) &&
    (!requirePriceProof ||
      parsePriceProof(extractSessionMetadata(metadata).price_proof) !== null)
  ) {
    return { kind: "ours", metadata };
  }
  return metadata?._origin ? { kind: "malformed" } : { kind: "foreign" };
};

const UNUSABLE_METADATA = {
  foreign: {
    log: "Square order does not carry app metadata",
    retryCompletedWebhook: false,
  },
  malformed: {
    log: "Square order is missing required metadata fields",
    retryCompletedWebhook: true,
  },
} as const satisfies Record<
  Exclude<SquareOrderMetadata["kind"], "ours">,
  { log: string; retryCompletedWebhook: boolean }
>;

const sessionMetadata = (
  order: SquareOrder,
  paidPaymentId: string | undefined,
): SessionMetadata | null => {
  const classified = classifyOrderMetadata(
    order.metadata,
    paidPaymentId !== undefined,
  );
  if (classified.kind === "ours") return classified.metadata;
  const unusable = UNUSABLE_METADATA[classified.kind];
  if (paidPaymentId && unusable.retryCompletedWebhook) {
    throw new PaymentReadError(
      "Completed Square order is missing required metadata",
    );
  }
  logDebug("Square", unusable.log);
  return null;
};

type SquareOrderPayment = {
  payment: SquarePayment | null;
  paymentReference: string;
};

const readOrderPayment = async (
  order: SquareOrder,
  paidPaymentId: string | undefined,
): Promise<SquareOrderPayment> => {
  const firstTenderPayment = order.tenders?.[0]?.paymentId;
  const paymentReference = paidPaymentId ?? firstTenderPayment ?? "";
  const payment = await sessionPayment(paymentReference);
  // A completed webhook must stay retryable until Square's read agrees.
  if (paidPaymentId && payment?.status !== "COMPLETED") {
    throw new PaymentReadError(
      `Square payment did not read back as completed (status=${
        payment?.status ?? "unreadable"
      })`,
    );
  }
  // Never book one order's signed metadata against another order's payment.
  if (payment?.orderId !== undefined && payment.orderId !== order.id) {
    throw new PaymentReadError("Square payment reports a different order");
  }
  return { payment, paymentReference };
};

/** Read one Square payment as the shared charge-money shape. */
const readSquareCharge = mapProviderReader(
  // A lambda, not the member itself: resolving it per call keeps test stubs live.
  (reference: string) => squareApi.readPayment(reference),
  (payment: SquarePayment): ProviderRead<ChargeMoney> => {
    if (payment.status !== "COMPLETED") {
      return { reason: "unsupported_status", status: "invalid" };
    }
    const captured = payment.amountMoney;
    const refunded = payment.refundedMoney;
    if (captured && refunded && captured.currency !== refunded.currency) {
      return { reason: "mismatched_money", status: "invalid" };
    }
    return chargeMoneyRead(
      captured?.amount,
      captured?.currency,
      squareMoneyReturned(refunded, captured),
    );
  },
);

/** Square's checkout-session builder (see {@link makeCreateCheckoutSession}). */
/* jscpd:ignore-start -- PaymentProvider interface conformance */
const createSquareCheckoutSession = makeCreateCheckoutSession(
  "square",
  // A lambda, not the member itself: the checkout builder is captured once
  // at module load, and resolving the member per call keeps test stubs live.
  (intent, baseUrl) => squareApi.createPaymentLink(intent, baseUrl),
  (result) => result.orderId,
  (result) => result.url,
);

/** Square payment provider implementation */
export const squarePaymentProvider: PaymentProvider = {
  createCheckoutSession: createSquareCheckoutSession,

  readCharge: readSquareCharge,

  refundCharge: keyedRefund(
    "square",
    (request) => squareApi.refundCharge(request),
    (reference) => squarePaymentProvider.readCharge(reference),
  ),
  /* jscpd:ignore-end */

  async resolveWebhookSession(
    listing: WebhookEvent,
  ): Promise<WebhookSessionResult> {
    const payment = webhookPayment(listing);

    // Skip non-completed payments to avoid unnecessary API calls
    if (payment.kind === "not_completed") {
      logDebug(
        "Square",
        `Skipping webhook for non-completed payment (status=${payment.status})`,
      );
      return "skip";
    }

    const session = await this.retrieveSession(payment.orderId, payment.id);
    return session ?? "skip";
  },

  /* jscpd:ignore-start -- PaymentProvider interface conformance, not
     duplication: every provider must write this exact member signature, but
     the bodies share no logic (SumUp reads its locally staged checkout;
     Square fetches the order and its payment from the API). */
  async retrieveSession(
    sessionId: string,
    paidPaymentId?: string,
  ): Promise<RetrieveSessionResult> {
    /* jscpd:ignore-end */
    const order = await readSessionOrder(sessionId, paidPaymentId);
    if (!order) return null;
    const metadata = sessionMetadata(order, paidPaymentId);
    if (!metadata) return null;

    // A webhook names the payment Square just reported COMPLETED, so it wins.
    // The order's tenders can lag behind it or still lead with an earlier
    // payment. Using the order's tenders instead can report this captured
    // charge as unpaid.
    const { payment, paymentReference } = await readOrderPayment(
      order,
      paidPaymentId,
    );

    // Money we can see was taken. A completed payment names its own amount, so
    // do not fall back to the order total once paid. Substituting the order
    // total lets a short or unreadable charge match the signed price and book
    // as paid in full. Until then only the order total exists, and nothing was
    // captured against it.
    const paid = payment?.status === "COMPLETED";
    const charged = paid ? payment.amountMoney : order.totalMoney;
    const amountTotal = charged?.amount;
    // An order Square canceled is a checkout nobody can pay again. The link
    // expiry task ends links this way. A buyer returning to one gets the cancel
    // page with its try-again link, not the waiting page.
    const canceled = order.state === "CANCELED";
    return validatedPaymentSession({
      // A missing amount stays missing: Number(null) is 0, which the
      // boundary accepts as a real free order.
      amountTotal: minorUnitNumber(amountTotal),
      createdAt: toCanonicalIso(order.createdAt),
      currency: charged?.currency,
      // The order id is the replay identity. It becomes
      // `processed_payments.payment_session_id`, so a redelivered webhook
      // reserves the same row. `payment.id` is only the payment reference.
      id: order.id,
      metadata,
      paymentReference,
      paymentStatus: canceled ? "failed" : paid ? "paid" : "unpaid",
      provider: "square",
    });
  },

  type: "square",

  verifyWebhookSignature: verifySquareWebhookSignature,
};

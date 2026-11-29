/**
 * The validate step of the payment machine: confirm with the provider that a
 * session is paid. Then prove — via its signed price proof — that the session
 * is ours before anything downstream processes or refunds it.
 */

import { addPageImageUrls } from "#db/image-urls.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { isSessionRejection } from "#payment/validated-session.ts";
import { cancelPageResponse } from "#routes/api/payment-processing/cancel.ts";
import {
  readSessionOrder,
  requireSignedListingId,
} from "#routes/api/payment-processing/metadata.ts";
import {
  type MissingOrder,
  missingOrderReturnPage,
  type OrderStanding,
} from "#routes/api/payment-processing/missing-order.ts";
import { replayHandledSession } from "#routes/api/payment-processing/placeholder-resume.ts";
import { answerRejectedSession } from "#routes/api/payment-processing/rejected-target.ts";
import {
  receiptServes,
  type SessionStanding,
  sessionStanding,
} from "#routes/api/payment-processing/session-standing.ts";
import { staffPaymentDiagnostics } from "#routes/api/payment-processing/staff-diagnostics.ts";
import type {
  SessionValidation,
  SignedVerdict,
} from "#routes/api/webhook-types.ts";
import { paymentErrorResponse } from "#routes/payment-response.ts";
import { htmlResponse } from "#routes/response.ts";
import { getSearchParam } from "#routes/url.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import { encodedAfter } from "#shared/encoded-after.ts";
import { ErrorCode, logDebug, logError } from "#shared/logger.ts";
import { verifiedPriceTotalOrNull } from "#shared/payment-signature.ts";
import {
  getPaymentProviderForExistingPayments,
  type ValidatedPaymentSession,
} from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";
import {
  paymentWaitingPage,
  WAITING_PAGE_RELOAD_LIMIT,
  waitingPageStillReloads,
} from "#templates/payment.tsx";

/** Makes a logger that records a payment-session error, prefixed with the
 * payment step it happened on (for example "redirect", "cancel"). */
export const paymentSessionErrorLogger =
  (step: string): ((detail: string) => void) =>
  (detail: string): void =>
    logError({
      code: ErrorCode.PAYMENT_SESSION,
      detail: `[${step}] ${detail}`,
    });

/** Log a payment session error with redirect context prefix */
const logRedirectError = paymentSessionErrorLogger("redirect");

/** The refusal for one refused checkout: a message page that, when the
 * refuser saw a browser request, also carries the facts this branch knows. */
const refusalResponse = async (
  request: Request | undefined,
  message: string,
  facts: { provider?: string; sessionId?: string; status?: string } = {},
  status = 400,
): Promise<Response> =>
  paymentErrorResponse(
    message,
    status,
    await staffPaymentDiagnostics(request, facts),
  );

const refusalPage = async (
  ...args: Parameters<typeof refusalResponse>
): Promise<SessionValidation> => ({
  ok: false,
  response: await refusalResponse(...args),
});

/** A session that cannot be read: log why and return the shared refusal. */
const sessionUnavailable = async (
  sessionId: string,
  why: string,
  request?: Request,
): Promise<SessionValidation> => {
  logRedirectError(`Session ${why} (session=${sessionId})`);
  return refusalPage(request, t("payment.error.session_not_found"), {
    sessionId,
  });
};

/** Raise a checkout we can prove is ours but whose booking will not read. */
const logUnreadableBooking = paymentSessionErrorLogger("booking");

/** The return URL that names this session — where one click re-asks the
 * provider, and where the waiting page's timed reload goes. */
const returnAgainHref = encodedAfter("/payment/success?session_id=");

/** The reload count the return URL carries, held to a whole number within
 * the limit, so a forged `wait` value changes no other page fact. */
const reloadsSoFarOn = (request: Request | undefined): number => {
  if (request === undefined) return 0;
  const count = parseNonNegativeInt(getSearchParam(request, "wait"));
  if (count === null) return 0;
  return Math.min(count, WAITING_PAGE_RELOAD_LIMIT);
};

/**
 * Evaluate a session's price proof against its metadata:
 *  - `null`: no proof at all.
 *  - `{ valid: false }`: a proof is present but does not verify (tampered
 *    metadata, or a foreign instance that signed with its own key).
 *  - `{ valid: true, total }`: a genuine proof binding `total`.
 *
 * Only the third case proves the session is ours. The first two both classify
 * as `ignore` (see {@link classifySession}).
 */
const evaluatePriceProof = async (
  session: ValidatedPaymentSession,
): Promise<null | { valid: false } | { valid: true; total: number }> => {
  const proof = session.metadata.price_proof;
  if (!proof) return null;
  const total = await verifiedPriceTotalOrNull(session.metadata);
  return total === null ? { valid: false } : { total, valid: true };
};

/**
 * The one place the trust matrix lives, so every downstream decision reads one
 * verdict.
 *
 * A valid price proof is the *only* signal that a session is ours. It cannot be
 * forged without our key, and our checkout always attaches one, so the
 * `_origin` marker plays no part: it is unsigned and forgeable.
 *
 * `ignore` neither processes nor refunds, because refunding an unverifiable
 * session can refund another instance's payment. A corrupted session of ours is
 * a support case, not an automatic refund.
 */
type SessionClass = SignedVerdict | { verdict: "ignore" };

/** The complete answer after checking both ownership and the signed booking.
 * A session we cannot prove is ours can be acknowledged. A session we can
 * prove is ours but cannot read must remain retryable. */
export type SessionIntentResult =
  | {
      kind: "ready";
      verdict: SignedVerdict;
      intent: BookingIntent;
      receipt: boolean;
    }
  | { kind: "missing"; missing: MissingOrder }
  | { kind: "unverifiable" }
  | { kind: "unreadable" };

export const classifySession = async (
  session: ValidatedPaymentSession,
): Promise<SessionClass> => {
  const evaluation = await evaluatePriceProof(session);
  if (evaluation === null || !evaluation.valid) return { verdict: "ignore" };
  // A charge in a currency other than the site's cannot be honored at the
  // signed total — the amount is in the wrong unit. It is refused like any
  // other mismatch and refunded rather than dropped.
  if (session.currency !== settings.currency.toUpperCase()) {
    return { agreed: evaluation.total, verdict: "mismatch" };
  }
  return session.amountTotal === evaluation.total
    ? { agreed: evaluation.total, verdict: "trusted" }
    : { agreed: evaluation.total, verdict: "mismatch" };
};

/** A saved placeholder can still hold refund work after order cleanup, so a
 * handled session answers with its replay. */
const missingOrderStanding = async (
  session: ValidatedPaymentSession,
  standing: SessionStanding,
): Promise<OrderStanding> => {
  if (standing.kind !== "handled") return standing;
  return {
    answer: await replayHandledSession(
      session,
      () => requireSignedListingId(session),
      standing.failure,
    ),
    kind: "handled",
  };
};

/** Classify both ownership and the booking carried by a paid session. */
export const classifySessionIntent = async (
  session: ValidatedPaymentSession,
): Promise<SessionIntentResult> => {
  const verdict = await classifySession(session);
  if (verdict.verdict === "ignore") return { kind: "unverifiable" };
  const order = await readSessionOrder(session);
  if (order.status === "unreadable") {
    logUnreadableBooking("Signed payment's booking could not be read");
    return { kind: "unreadable" };
  }
  // Each surface answers a missing order from where the session stands. A
  // receipt proves that the session settled. It serves a replay, and it
  // books nobody.
  const standing =
    order.status === "read" && !order.receipt
      ? null
      : await sessionStanding(
          session.id,
          order.status === "read" && order.receipt,
        );
  if (
    order.status === "read" &&
    (standing === null || receiptServes(standing))
  ) {
    return {
      intent: order.intent,
      kind: "ready",
      receipt: order.receipt,
      verdict,
    };
  }
  return {
    kind: "missing",
    missing: {
      reason: order.status === "read" ? "order_missing" : order.status,
      session,
      standing: await missingOrderStanding(
        session,
        requireValue(standing, "A missing order has a standing"),
      ),
    },
  };
};

export const validatePaidSession = async (
  sessionId: string,
  request?: Request,
): Promise<SessionValidation> => {
  // An in-flight checkout can complete after the operator switched new sales
  // off, so resolve the provider that captured the payment rather than the
  // new-sales gate.
  const provider = await getPaymentProviderForExistingPayments();
  if (!provider) {
    logRedirectError(`No payment provider configured (session=${sessionId})`);
    return refusalPage(request, t("payment.error.provider_not_configured"), {
      sessionId,
    });
  }

  const session = await provider.retrieveSession(sessionId);
  if (isSessionRejection(session)) {
    return {
      ok: false,
      response: await answerRejectedSession(session, logRedirectError, request),
    };
  }
  if (!session) {
    return sessionUnavailable(sessionId, "not found", request);
  }

  // Declined or expired checkout: SumUp's hosted page has a single redirect
  // URL for every outcome, so a card decline lands here. Show the friendly
  // cancel/try-again page, not a "contact support" error.
  if (session.paymentStatus === "failed") {
    return {
      ok: false,
      response: await cancelPageResponse(session, logRedirectError),
    };
  }

  if (session.paymentStatus !== "paid") {
    // A hosted checkout redirects on flow completion, and its transaction
    // status can settle later, so this is a normal state. Tell the buyer,
    // not the owner's error channel.
    const reloads = reloadsSoFarOn(request);
    logDebug(
      "Payment",
      `Payment not confirmed yet (session=${sessionId}, status=${session.paymentStatus})`,
    );
    await addPageImageUrls([settings.siteFooter]);
    return {
      ok: false,
      response: htmlResponse(
        paymentWaitingPage({
          checkAgainHref: returnAgainHref(sessionId),
          diagnostics: await staffPaymentDiagnostics(request, {
            provider: session.provider,
            sessionId,
            status: session.paymentStatus,
          }),
          refreshUrl: waitingPageStillReloads(reloads)
            ? `${returnAgainHref(sessionId)}&wait=${reloads + 1}`
            : null,
        }),
      ),
    };
  }

  // Only a session carrying a valid price proof is provably ours. Without one
  // we cannot prove ownership (foreign instance sharing the provider, replayed
  // or corrupt data), so we neither process nor refund it. Refunding an
  // unverifiable session can refund another instance's payment.
  const classified = await classifySessionIntent(session);
  const knownFacts = {
    provider: session.provider,
    sessionId,
    status: session.paymentStatus,
  };
  if (classified.kind === "unverifiable") {
    logRedirectError(`Unrecognized payment session (session=${sessionId})`);
    return refusalPage(
      request,
      t("payment.error.session_not_recognized"),
      knownFacts,
    );
  }
  if (classified.kind === "unreadable") {
    return refusalPage(
      request,
      t("payment.error.verification_failed"),
      knownFacts,
      503,
    );
  }
  if (classified.kind === "missing") {
    return {
      ok: false,
      response: await missingOrderReturnPage(classified.missing, {
        refuse: (message, status) =>
          refusalResponse(request, message, knownFacts, status),
      }),
    };
  }
  return {
    data: {
      intent: classified.intent,
      receipt: classified.receipt,
      session,
      verdict: classified.verdict,
    },
    ok: true,
  };
};

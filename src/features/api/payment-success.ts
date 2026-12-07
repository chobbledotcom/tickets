import { bookedPathGroupIds } from "#booking/signed-metadata.ts";
import { getPackageDisplaysByIds } from "#db/groups/package-display.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { clearSessionTokens } from "#db/processed-payments.ts";
import { settingsRead } from "#db/settings/read.ts";
import { unique } from "#fp";
import { t } from "#i18n";
import {
  type RedirectOutcome,
  settleSessionById,
} from "#routes/api/payment-callback.ts";
import { cancelPageResponse } from "#routes/api/payment-processing/cancel.ts";
import { formatPaymentError } from "#routes/api/payment-processing/index.ts";
import { missingOrderReturnPage } from "#routes/api/payment-processing/missing-order.ts";
import { failureDetail } from "#routes/api/payment-processing/refunds.ts";
import {
  answerRejectedSession,
  type RejectedCharge,
} from "#routes/api/payment-processing/rejected-target.ts";
import {
  paymentSessionErrorLogger,
  sessionNotFoundPage,
} from "#routes/api/payment-processing/session-errors.ts";
import {
  type StaffPaymentFacts,
  staffPaymentDiagnostics,
} from "#routes/api/payment-processing/staff-diagnostics.ts";
import { paymentErrorResponse } from "#routes/payment-response.ts";
import { getFromEmailIfConfigured } from "#routes/public/ticket-routes.ts";
import {
  htmlResponse,
  publicPageResponse,
  redirectResponse,
} from "#routes/response.ts";
import {
  parseTokens,
  verifyTokensWithRealLine,
} from "#routes/tickets/token-utils.ts";
import { getSearchParam } from "#routes/url.ts";
import { encodedAfter } from "#shared/encoded-after.ts";
import { dispatchKind, type KindAnswers } from "#shared/fp-bind.ts";
import { ErrorCode, logDebug, logError } from "#shared/logger.ts";
import { hasNamedBookingPath } from "#shared/package-privacy.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";
import {
  paymentWaitingPage,
  successPage,
  WAITING_PAGE_RELOAD_LIMIT,
  waitingPageStillReloads,
} from "#templates/payment.tsx";

/** The payment session id from a success redirect: Stripe's `session_id`, or
 * Square's `orderId` when `session_id` is absent. "" when neither is present. */
const redirectSessionId = (request: Request): string =>
  getSearchParam(request, "session_id") || getSearchParam(request, "orderId");

/** The success redirect a buyer's browser made, and the session it names. */
type RedirectVisit = { readonly request: Request; readonly sessionId: string };

/** Log a payment session error with redirect context prefix */
const logRedirectError = paymentSessionErrorLogger("redirect");

/** Render the paid success page, drawing the sender email from settings. Shared
 * by the direct-render redirect path and the verified-tokens render path. */
const renderPaidSuccessPage = async (
  thankYouUrl: string,
  ticketUrl: string,
): Promise<Response> => {
  const fromEmail = await getFromEmailIfConfigured();
  return publicPageResponse(() =>
    successPage({ fromEmail, paid: true, thankYouUrl, ticketUrl }),
  );
};

const pathsShowListings = async (
  bookingGroupIds: readonly number[],
): Promise<boolean> => {
  if (bookingGroupIds.includes(0)) return true;
  const displays = await getPackageDisplaysByIds(bookingGroupIds);
  return hasNamedBookingPath(displays, bookingGroupIds);
};

/** Only a named path can expose the listing's configured URL. */
const singleListingThankYou = async (
  listingId: number,
  bookingGroupIds: readonly number[],
): Promise<string> => {
  if (!(await pathsShowListings(bookingGroupIds))) return "";
  const listing = await getListingWithCount(listingId);
  return listing?.thankYouUrl.trim() ?? "";
};

/** The success page for a booked session. The ticket token is finalized
 * atomically with the booking, so a racing webhook and redirect always
 * resolve the same attendee and token. The provider names the session: a
 * return URL can carry an older name for it. */
const bookedResponse = async ({
  intent,
  result,
  session,
}: Extract<RedirectOutcome, { kind: "booked" }>): Promise<Response> => {
  // A parent booking carries an explicit thank-you URL through its signed
  // metadata so folding a child (which makes the order multi-listing) doesn't
  // drop the parent's configured redirect. The token-derive render keys off the
  // booked listing ids, so it can't recover that URL once >1 listing is booked
  // — that path renders the success page directly here (below), where the
  // verified intent still holds it, rather than redirecting to the token path.
  // A balance checkout's single synthetic line references a listing but
  // selects no path, so a balance payment never shows a thank-you redirect —
  // whatever its original booking's paths were.
  const isBalancePayment = intent.balanceAttendeeId !== undefined;
  const bookingGroupIds = isBalancePayment
    ? []
    : bookedPathGroupIds(intent.items, intent.allocations ?? []);
  const explicitThankYou =
    !isBalancePayment &&
    intent.thankYouUrl &&
    (await pathsShowListings(bookingGroupIds))
      ? intent.thankYouUrl
      : "";

  // Direct-render path: render the success page here (with the ticket URL drawn
  // from the persisted/just-created tokens) so the parent's thank-you URL is
  // honoured and a reload still finds the token in the DB.
  if (explicitThankYou && result.ticketTokens.length > 0) {
    return renderPaidSuccessPage(
      explicitThankYou,
      `/t/${result.ticketTokens.join("+")}`,
    );
  }

  // Redirect path: the tokens go in the URL, so clear any a racing webhook stored
  // (consumed now via the redirect URL), then redirect.
  // encodeURIComponent preserves + as %2B so URLSearchParams.get() decodes it back correctly
  if (result.ticketTokens.length > 0) {
    await clearSessionTokens(session.id);
    return redirectResponse(
      `/payment/success?tokens=${encodeURIComponent(
        result.ticketTokens.join("+"),
      )}`,
    );
  }

  // Already-processed session (no tokens available) - render directly. An
  // explicit (parent) thank-you URL from the intent wins; otherwise resolve the
  // listing lazily (the only place a thank-you URL is needed) so the webhook
  // path never loads it; a since-deleted listing simply yields no URL.
  const thankYouUrl =
    explicitThankYou ||
    (!isBalancePayment &&
    unique(intent.items.map((item) => item.e)).length === 1
      ? await singleListingThankYou(result.listingId, bookingGroupIds)
      : "");
  return publicPageResponse(() =>
    successPage({ paid: true, thankYouUrl, ticketUrl: null }),
  );
};

/** The refusal page for one refused checkout. An owner also gets the facts
 * the refusing branch knows. */
const refusalPage = async (
  request: Request,
  message: string,
  facts: StaffPaymentFacts,
  status = 400,
): Promise<Response> =>
  paymentErrorResponse(
    message,
    status,
    await staffPaymentDiagnostics(request, facts),
  );

/** The facts an owner reads about a checkout the provider found. */
const sessionFacts = (
  session: ValidatedPaymentSession,
  sessionId: string,
): StaffPaymentFacts => ({
  provider: session.provider,
  sessionId,
  status: session.paymentStatus,
});

/** The engine did not book the session. Logged once, here at the redirect
 * boundary. */
const notBookedPage = async (
  outcome: Extract<RedirectOutcome, { kind: "held" | "settled" | "unsettled" }>,
  { request, sessionId }: RedirectVisit,
): Promise<Response> => {
  logError({
    code: ErrorCode.PAYMENT_SESSION,
    detail: `[redirect] ${failureDetail(outcome.result)}`,
    listingId: outcome.listingId,
  });
  return refusalPage(
    request,
    formatPaymentError(outcome.result),
    sessionFacts(outcome.session, sessionId),
    outcome.result.status,
  );
};

/** The return URL that names this session — where one click re-asks the
 * provider, and where the waiting page's timed reload goes. */
const returnAgainHref = encodedAfter("/payment/success?session_id=");

/** The reload count the return URL carries, held to a whole number within
 * the limit, so a forged `wait` value changes no other page fact. */
const reloadsSoFarOn = (request: Request): number => {
  const count = parseNonNegativeInt(getSearchParam(request, "wait"));
  if (count === null) return 0;
  return Math.min(count, WAITING_PAGE_RELOAD_LIMIT);
};

/** A hosted checkout redirects on flow completion, and its transaction status
 * can settle later, so an unpaid session is a normal state. Tell the buyer,
 * not the owner's error channel. */
const waitingResponse = async (
  { session }: { readonly session: ValidatedPaymentSession },
  { request, sessionId }: RedirectVisit,
): Promise<Response> => {
  const reloads = reloadsSoFarOn(request);
  logDebug(
    "Payment",
    `Payment not confirmed yet (session=${sessionId}, status=${session.paymentStatus})`,
  );
  await addPageImageUrls([settingsRead.siteFooter]);
  return htmlResponse(
    paymentWaitingPage({
      checkAgainHref: returnAgainHref(sessionId),
      diagnostics: await staffPaymentDiagnostics(
        request,
        sessionFacts(session, sessionId),
      ),
      refreshUrl: waitingPageStillReloads(reloads)
        ? `${returnAgainHref(sessionId)}&wait=${reloads + 1}`
        : null,
    }),
  );
};

const rejectedResponse = (
  outcome: RejectedCharge,
  { request }: RedirectVisit,
): Promise<Response> =>
  answerRejectedSession(outcome, logRedirectError, request);

/** What the success redirect shows for each outcome. */
const REDIRECT_ANSWERS: KindAnswers<
  RedirectOutcome,
  Promise<Response>,
  RedirectVisit
> = {
  booked: bookedResponse,
  // Declined or expired checkout: SumUp's hosted page has a single redirect
  // URL for every outcome, so a card decline lands here. Show the friendly
  // cancel/try-again page, not a "contact support" error.
  failed: ({ session }) => cancelPageResponse(session, logRedirectError),
  held: notBookedPage,
  // The sealed order is gone or does not open: where the session stands
  // decides the page.
  missing: (missing, { request, sessionId }) =>
    missingOrderReturnPage(missing, {
      refuse: (message, status) =>
        refusalPage(
          request,
          message,
          sessionFacts(missing.session, sessionId),
          status,
        ),
    }),
  no_provider: (_outcome, { request, sessionId }) => {
    logRedirectError(`No payment provider configured (session=${sessionId})`);
    return refusalPage(request, t("payment.error.provider_not_configured"), {
      sessionId,
    });
  },
  rejected: rejectedResponse,
  rejected_unsettled: rejectedResponse,
  settled: notBookedPage,
  unpaid: waitingResponse,
  // Only a session carrying a valid price proof is provably ours. Without one
  // we cannot prove ownership (foreign instance sharing the provider, replayed
  // or corrupt data), so we neither process nor refund it. Refunding an
  // unverifiable session can refund another instance's payment.
  unreadable: ({ session }, { request, sessionId }) =>
    refusalPage(
      request,
      t("payment.error.verification_failed"),
      sessionFacts(session, sessionId),
      503,
    ),
  unrecognised: (_outcome, { request, sessionId }) =>
    sessionNotFoundPage(logRedirectError, sessionId, request),
  unsettled: notBookedPage,
  unverifiable: ({ session }, { request, sessionId }) => {
    logRedirectError(`Unrecognized payment session (session=${sessionId})`);
    return refusalPage(
      request,
      t("payment.error.session_not_recognized"),
      sessionFacts(session, sessionId),
    );
  },
};

const processSessionAndRedirect = async (
  sessionId: string,
  request: Request,
): Promise<Response> => {
  const outcome = await settleSessionById(sessionId);
  return dispatchKind(REDIRECT_ANSWERS, outcome.kind, outcome, {
    request,
    sessionId,
  });
};

/** Render the success page from a verified tokens query parameter. */
const renderSuccessFromTokens = async (
  tokensParam: string,
): Promise<Response> => {
  const tokens = parseTokens(tokensParam);
  // Only tokens with a real (quantity > 0) line are valid: an all-ghost token's
  // /t link would 404, and a ghost line must not inflate the single-listing
  // thank-you check.
  const { verifiedTokens, listingIds, bookingGroupIds } =
    await verifyTokensWithRealLine(tokens);

  if (verifiedTokens.length === 0) {
    return paymentErrorResponse("Invalid payment callback");
  }

  const ticketUrl = `/t/${verifiedTokens.join("+")}`;

  // Only use thank_you_url for one listing on paths that show listing names.
  const uniqueListingIds = unique(listingIds);
  const thankYouUrl =
    uniqueListingIds.length === 1
      ? await singleListingThankYou(uniqueListingIds[0]!, bookingGroupIds)
      : "";

  return renderPaidSuccessPage(thankYouUrl, ticketUrl);
};

/** Handle GET /payment/success after a successful payment. */
export const handlePaymentSuccess = async (
  request: Request,
): Promise<Response> => {
  // Stripe uses session_id via {CHECKOUT_SESSION_ID} template variable;
  // Square appends orderId as a query parameter to the redirect URL.
  const sessionId = redirectSessionId(request);
  if (sessionId) return processSessionAndRedirect(sessionId, request);

  const tokensParam = getSearchParam(request, "tokens");
  if (tokensParam) return renderSuccessFromTokens(tokensParam);

  const url = new URL(request.url);
  const paramKeys = [...url.searchParams.keys()].join(",") || "none";
  const referer = request.headers.get("referer") ?? "none";
  logError({
    code: ErrorCode.PAYMENT_SESSION,
    detail: `Payment success callback with no session_id or tokens | params=[${paramKeys}] referer=${referer}`,
  });
  return paymentErrorResponse(
    "Invalid payment callback",
    400,
    await staffPaymentDiagnostics(request, {}),
  );
};

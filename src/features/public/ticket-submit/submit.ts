/** Submitted-form processing: parse and price the form, then complete the
 * booking or price a quote. */

import { placeOrder, withPaidBookingMetadata } from "#booking/place-order.ts";
import { withCsrfForm } from "#features/http/csrf.ts";
import { errorRedirect, htmlResponse } from "#features/http/response.ts";
import {
  orderSummary,
  orderSummaryMessage,
} from "#features/public/order-summary.tsx";
import { ticketFormErrorResponse } from "#features/public/ticket-form.ts";
import { ticketPageUrl } from "#features/public/ticket-page-url.ts";
import { checkAvailability } from "#features/public/ticket-payment.ts";
import type { TicketCtx } from "#features/public/types.ts";
import { isPaymentsEnabled } from "#shared/config.ts";
import { formatCurrency } from "#shared/currency/index.ts";
import {
  ATTENDEE_DEMO_FIELDS,
  applyDemoOverrides,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/forms/data.ts";
import { validateTicketFields } from "./parse.ts";
import {
  reserveTicketOrder,
  startTicketCheckout,
  TICKETS_UNAVAILABLE_MESSAGE,
  ticketPlacementResponse,
} from "./paths.ts";
import {
  type PrepareResult,
  prepareOrder,
  singleListingThankYouUrl,
} from "./prepare.ts";
import {
  checkSoldOutTiers,
  priceSubmissionWithContact,
  validatePaymentUpgrade,
} from "./pricing.ts";

/** A parsed-and-priced order (the ok branch of {@link prepareOrder}). */
type PreparedOrder = Extract<PrepareResult, { ok: true }>;

/** Inputs handed to a booking-page POST route after CSRF and order preparation. */
type PreparedTicketRoute = {
  readonly ctx: TicketCtx;
  readonly errorResponse: (message: string) => Response;
  readonly form: FormParams;
  readonly prepared: PreparedOrder;
};

/** Validate contact fields, price with the buyer's real visit count, and
 * re-validate when repricing turns a free order into a paid one. */
const resolveContactAndPricing = async (
  form: FormParams,
  foldedCtx: TicketCtx,
  pricingParams: PreparedOrder["pricingParams"],
  requiresPaidFields: boolean,
) => {
  const initialContact = validateTicketFields(
    form,
    foldedCtx,
    requiresPaidFields,
  );
  if (initialContact instanceof Response) return initialContact;
  const initialPricing = await priceSubmissionWithContact(
    initialContact,
    pricingParams,
  );
  const contact = validatePaymentUpgrade(
    form,
    foldedCtx,
    requiresPaidFields,
    initialPricing.pricedOrder.total > 0,
  );
  if (contact instanceof Response) return contact;
  if (!contact) {
    return { contact: initialContact, ...initialPricing };
  }
  return {
    contact,
    ...(await priceSubmissionWithContact(contact, pricingParams)),
  };
};

/** Process submitted form after CSRF, demo overrides, and order preparation. */
const processSubmission = async ({
  ctx,
  errorResponse,
  form,
  prepared,
}: PreparedTicketRoute): Promise<Response> => {
  const { allocations, pricingParams, pricedOrder } = prepared;
  const { date, dayCount, hasCustomisable, info, quantities } = pricingParams;
  // The folded ctx carries the page listings plus the selected children, so it
  // drives contact-field requirements, availability, and reservation creation.
  // The original page ctx still determines the thank-you redirect. A fold
  // keeps every single parent's configured URL.
  const foldedCtx = pricingParams.ctx;
  const thankYouUrl = singleListingThankYouUrl(ctx, pricingParams.items);

  const resolved = await resolveContactAndPricing(
    form,
    foldedCtx,
    pricingParams,
    pricedOrder.total > 0,
  );
  if (resolved instanceof Response) return resolved;
  const { contact, intent, pricedOrder: finalPricedOrder, visits } = resolved;

  // Run the sold-out check at the buyer's real visit count, now known. A tier
  // that does not apply — a cart below its minimum, or too few visits — is not
  // reported sold out.
  const soldOut = await checkSoldOutTiers(pricingParams, visits);
  if (soldOut) return errorResponse(soldOut);

  const placement = await placeOrder({
    hasSpots: () =>
      checkAvailability(foldedCtx.listings, quantities, date, dayCount),
    intent,
    reserve: () =>
      reserveTicketOrder({
        allocations,
        contact,
        ctx: foldedCtx,
        date,
        dayCount,
        hasCustomisable,
        info,
        intent,
        items: pricingParams.items,
        pricedOrder: finalPricedOrder,
        quantities,
      }),
    startCheckout: () =>
      startTicketCheckout({
        ctx: foldedCtx,
        info,
        intent: withPaidBookingMetadata(intent, {
          allocations,
          foldedListingCount: foldedCtx.listings.length,
          pageListingCount: ctx.listings.length,
          thankYouUrl,
        }),
      }),
    total: finalPricedOrder.total,
  });
  return ticketPlacementResponse(
    { folded: foldedCtx, page: ctx, thankYouUrl },
    placement,
  );
};

/** A booking-page POST route: check CSRF, prepare the order, then call
 * `handle`. `onCsrfError` and `onPrepareError` shape failures for the route
 * medium (redirect for submit, HTML fragment for quote). */
const ticketFormRoute =
  (
    onCsrfError: (ctx: TicketCtx) => (message: string) => Response,
    onPrepareError: (ctx: TicketCtx) => (message: string) => Response,
    handle: (route: PreparedTicketRoute) => Promise<Response>,
    beforePrepare?: (form: FormParams) => void,
  ) =>
  (request: Request, ctx: TicketCtx): Promise<Response> =>
    withCsrfForm(request, onCsrfError(ctx), async (form) => {
      beforePrepare?.(form);
      const errorResponse = onPrepareError(ctx);
      const prepared = await prepareOrder(ctx, form);
      return prepared.ok
        ? handle({ ctx, errorResponse, form, prepared })
        : errorResponse(prepared.error);
    });

/** Handle POST for ticket registration */
export const submitTicket = ticketFormRoute(
  // CSRF failures redirect with a flash (the token expired or was tampered
  // with — the page reloads with a fresh token). Field-level validation
  // errors instead re-render inline so the visitor keeps what they entered.
  (ctx) => (message) => errorRedirect(ticketPageUrl(ctx), message),
  ticketFormErrorResponse,
  processSubmission,
  (form) => applyDemoOverrides(form, ATTENDEE_DEMO_FIELDS),
);

/**
 * A quote strips the PII needed to look up a buyer's visit count, so it runs at
 * zero visits. A returning buyer's `min_visits` modifiers are therefore absent.
 * The submit path reprices with the real count before it charges.
 *
 * With no payment provider the booking is taken without charging. A paid
 * order still owes its full value. The quote surfaces the amount owed and
 * never implies that the order is free.
 */
const renderQuote = async ({
  errorResponse,
  prepared,
}: PreparedTicketRoute): Promise<Response> => {
  const { pricingParams, pricedOrder } = prepared;
  const soldOut = await checkSoldOutTiers(pricingParams, 0);
  if (soldOut) return errorResponse(soldOut);
  // Reject a cart that used up its capacity, as the booking submit does. For
  // example, a dated daily listing whose capped group is full for the chosen
  // day. The folded ctx (page listings ∪ selected children) drives the check,
  // so a quote reflects the children's capacity too.
  const available = await checkAvailability(
    pricingParams.ctx.listings,
    pricingParams.quantities,
    pricingParams.date,
    pricingParams.dayCount,
  );
  if (!available) {
    return errorResponse(TICKETS_UNAVAILABLE_MESSAGE);
  }
  if (isPaymentsEnabled()) {
    return htmlResponse(
      orderSummary(pricedOrder, Boolean(pricingParams.reservationAmount)),
    );
  }
  // No payment provider: the booking is taken without charging. A paid order
  // still records its full value as the amount owed (see processSubmission).
  // Show the tax-inclusive debt without a booking fee.
  return htmlResponse(
    pricedOrder.tax.total > 0
      ? orderSummaryMessage(
          `No online payment is needed now — you'll owe ${formatCurrency(
            pricedOrder.tax.total,
          )} for this order.`,
        )
      : orderSummaryMessage("No payment required for this order."),
  );
};

/**
 * Handle POST for the `/calculate` running total. The route runs the same
 * parse-and-price path as a real submission. It stops before contact
 * validation or any database write and returns the priced order as an HTML
 * fragment. The route never reads PII fields: a quote prices the cart with an
 * empty contact. The client strips them before it sends, and the server
 * ignores any that arrive.
 */
export const calculateTicket = ticketFormRoute(
  () => (message) => htmlResponse(orderSummaryMessage(message), 403),
  () => (message) => htmlResponse(orderSummaryMessage(message)),
  renderQuote,
);

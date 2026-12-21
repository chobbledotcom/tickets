/** Submitted-form processing: parse and price the form, then complete the
 * booking or price a quote. */

import { placeOrder, withPaidBookingMetadata } from "#booking/place-order.ts";
import { withCsrfForm } from "#routes/csrf.ts";
import { renderCtx } from "#routes/public/render-context.ts";
import {
  ticketFormErrorResponse,
  ticketResponse,
} from "#routes/public/ticket-form.ts";
import { checkAvailability } from "#routes/public/ticket-payment.ts";
import type { TicketCtx } from "#routes/public/types.ts";
import { FormRefusal, htmlResponse } from "#routes/response.ts";
import { isPaymentsEnabled } from "#shared/config.ts";
import { formatCurrency } from "#shared/currency.ts";
import {
  ATTENDEE_DEMO_FIELDS,
  applyDemoOverrides,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  orderSummary,
  orderSummaryMessage,
} from "#templates/public/order-summary.tsx";
import { validateTicketFields, verifiedQrOverrideOrNull } from "./parse.ts";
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

/** Process submitted form after CSRF and demo overrides. */
const processSubmission = async (
  request: Request,
  ctx: TicketCtx,
  form: FormParams,
  prepared: PreparedOrder,
): Promise<Response> => {
  const errorResponse = ticketFormErrorResponse(ctx);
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
  if (soldOut) return errorResponse(soldOut, 409);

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
      startTicketCheckout(request, {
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
  return ticketPlacementResponse({ errorResponse, thankYouUrl }, placement);
};

const quoteError = (message: string, status: number) =>
  htmlResponse(orderSummaryMessage(message), status);

/**
 * A quote strips the PII needed to look up a buyer's visit count, so it runs at
 * zero visits. A returning buyer's `min_visits` modifiers are therefore absent.
 * The submit path reprices with the real count before it charges.
 *
 * With no payment provider the booking is taken without charging. A paid
 * order still owes its full value. The quote surfaces the amount owed and
 * never implies that the order is free.
 */
const renderQuote = async (prepared: PreparedOrder): Promise<Response> => {
  const { pricingParams, pricedOrder } = prepared;
  const soldOut = await checkSoldOutTiers(pricingParams, 0);
  if (soldOut) return quoteError(soldOut, 409);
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
    return quoteError(TICKETS_UNAVAILABLE_MESSAGE, 409);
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

const renderRefusal = async (
  ctx: TicketCtx,
  error: string,
  status: number,
  token?: string,
) => {
  const page = await renderCtx(ctx);
  const draft = token
    ? {
        ...page,
        prefill: { ...(page.prefill ?? { listings: new Map() }), token },
      }
    : page;
  return ticketResponse(draft)(error, status);
};

/** Quotes stop before contact validation. Only a verified QR price can
 * return to the form, outside the ordinary draft fields. */
export const submitTicket = (
  request: Request,
  ctx: TicketCtx,
  mode?: "calculate",
): Promise<Response> =>
  withCsrfForm(
    request,
    mode === "calculate"
      ? quoteError
      : (message, status) => renderRefusal(ctx, message, status),
    async (form) => {
      if (mode !== "calculate") applyDemoOverrides(form, ATTENDEE_DEMO_FIELDS);
      const qr = await verifiedQrOverrideOrNull(form, ctx);
      const prepared = await prepareOrder(ctx, form, qr);
      if (mode === "calculate") {
        return prepared.ok
          ? renderQuote(prepared)
          : quoteError(prepared.error, prepared.status);
      }
      if (!prepared.ok)
        return renderRefusal(ctx, prepared.error, prepared.status, qr?.token);
      const response = await processSubmission(request, ctx, form, prepared);
      return response instanceof FormRefusal
        ? renderRefusal(ctx, response.message, response.status, qr?.token)
        : response;
    },
  );

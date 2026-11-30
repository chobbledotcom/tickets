/**
 * The two ways a validated, priced web order completes: through the payment
 * provider (paid) or straight to a stored reservation (free / zero-total /
 * payments-disabled). `placeOrder` decides which step the priced total
 * demands, and {@link ticketPlacementResponse} answers each outcome.
 */

import type { OrderSpan } from "#booking/order-span.ts";
import type { PlacedOrder } from "#booking/place-order.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { requirePublicDefaultStatus } from "#db/attendee-statuses.ts";
import type { ChildAllocation } from "#db/attendee-types.ts";
import { createFreeReservation } from "#routes/public/free-reservation.ts";
import {
  type AnswerInfo,
  type extractContact,
  listingAnswerMaps,
  ticketFormErrorResponse,
} from "#routes/public/ticket-form.ts";
import { ticketPageUrl } from "#routes/public/ticket-page-url.ts";
import {
  type CheckoutStart,
  checkoutStartResponses,
  startProviderCheckout,
} from "#routes/public/ticket-payment.ts";
import type { TicketCtx } from "#routes/public/types.ts";
import { errorRedirect, redirectResponse } from "#routes/response.ts";
import { owedOrderForLedger } from "#shared/checkout-ledger.ts";
import {
  type PricedOrder,
  priceCheckout,
  ticketPaymentBreakdown,
} from "#shared/checkout-pricing.ts";
import { isPaymentsEnabled } from "#shared/config.ts";
import type { KindAnswers } from "#shared/fp-bind.ts";
import type { CheckoutIntent, CheckoutItem } from "#shared/payments.ts";
import { queueRegistrationSends } from "#shared/webhook/delivery.ts";
import { computeListingTextAnswerIdMap } from "./parse.ts";

export type PathParams = OrderSpan & {
  ctx: TicketCtx;
  contact: ReturnType<typeof extractContact>;
  info: AnswerInfo;
};

export type PaymentPathParams = Pick<PathParams, "ctx" | "info"> & {
  intent: CheckoutIntent;
};

/** A stored web reservation, or the reason the write refused it. */
type TicketReservation =
  | { kind: "reserved"; token: string }
  | { kind: "not_reserved"; error: string };

/** How a web order ended. */
export type TicketPlacement = PlacedOrder<CheckoutStart, TicketReservation>;

/** Shown when a cart's tickets sell out between page load and submission. */
export const TICKETS_UNAVAILABLE_MESSAGE =
  "Sorry, some tickets are no longer available";

/** Start the paid checkout. `placeOrder` runs this only after the
 * availability check passed. The encrypted free-text strings are created here,
 * so a rejected over-capacity submission never leaves orphaned plaintext rows. */
export const startTicketCheckout = async (
  request: Request,
  params: PaymentPathParams,
): Promise<CheckoutStart> => {
  const { ctx, info, intent } = params;
  const listingTextAnswerIds = await computeListingTextAnswerIdMap(ctx, info);
  if (listingTextAnswerIds !== undefined) {
    intent.listingTextAnswerIds = listingTextAnswerIds;
    intent.textAnswers = Object.fromEntries(
      info.textAnswers.map(({ questionId, text }) => [
        String(questionId),
        text,
      ]),
    );
  }
  return startProviderCheckout(
    `ticket items=${intent.items.length}`,
    request,
    intent,
  );
};

/**
 * The reservation-amount the public-default status charges as a deposit, or
 * undefined when public bookings are paid in full. Drives the deposit pricing
 * on the paid path: items keep their full prices (so the booking fee stays on
 * the full order) and each line is charged only this fraction up front.
 */
export const publicReservationAmount = async (): Promise<
  string | undefined
> => {
  const status = await requirePublicDefaultStatus();
  return status.isReservation && status.reservationAmount
    ? status.reservationAmount
    : undefined;
};

/**
 * Store a reservation without a payment provider. A sold-out race rolls the
 * whole order back.
 *
 * Reached for every zero-total cart, and for every cart when payments are
 * disabled. Either way the resolved modifiers are persisted and their stock
 * consumed, so a stock-limited answer tier stays capped across free bookings,
 * not only paid ones.
 */
export const reserveTicketOrder = async (
  params: PathParams & {
    items: CheckoutItem[];
    /** The final priced order and the intent it was priced from. */
    intent: CheckoutIntent;
    pricedOrder: PricedOrder;
    allocations?: ChildAllocation[];
  },
): Promise<TicketReservation> => {
  const {
    ctx,
    items,
    date,
    dayCount,
    contact,
    info,
    intent,
    pricedOrder,
    allocations,
  } = params;
  const paymentsEnabled = isPaymentsEnabled();
  // With no payment provider configured we still accept bookings for paid
  // items. The order is recorded exactly like a zero-deposit reservation.
  // Nothing is collected up front. The full value of the booking becomes the
  // amount owed. reservationAmount "0" charges every line zero. The remaining
  // balance then captures the full order value. The public-default status
  // configures a reservation amount, but no deposit can be taken without a
  // provider, so the configured value does not apply here.
  const breakdownIntent: CheckoutIntent = paymentsEnabled
    ? intent
    : { ...intent, reservationAmount: "0" };
  const paymentBreakdown = ticketPaymentBreakdown(breakdownIntent);
  const result = await createFreeReservation({
    allocations,
    contact,
    date,
    dayCount,
    // One booking row per checkout line — a listing booked through two paths
    // (overlapping packages, or a package plus standalone) keeps one row per
    // path, each carrying its own package id and charged amount.
    items,
    // Always dual-write the ledger. The outstanding balance is projected from
    // it, so an owed booking must record its legs at creation. A paid or
    // enabled zero-total checkout posts the priced order. That case is a fully
    // discounted or zero-deposit reservation. A provider-less booking is
    // recast as an OWED order. Nothing was collected and no fee is booked, so
    // `owedOrderForLedger` drops every extra and zeroes the total. The posts
    // carry the gross `sale`/owed legs. A surcharge add-on posts its own
    // `modifier` leg. No `fee` or `payment` leg appears. The breakdown intent
    // stays fee-bearing and still drives the remaining balance.
    ledgerOrder: paymentsEnabled
      ? pricedOrder
      : owedOrderForLedger(priceCheckout(breakdownIntent)),
    // The answers commit in the same atomic boundary as the booking, so a
    // failing answers write rolls the reservation back instead of leaving a
    // booked order with no answers.
    listingAnswers: listingAnswerMaps(info, ctx.questionListingMap),
    listings: ctx.listings,
    // Record modifier usage (and consume stock) on every completion. This
    // includes bookings taken with no payment provider, so a stock-limited
    // answer tier is capped across all bookings. The cap is not limited to the
    // paid bookings that the webhook consumes. The applied amounts are the real
    // per-modifier impact. A provider-less booking owes the full order value,
    // modifiers included, so its modifiers count like a zero-deposit
    // reservation's.
    modifierUsages: pricedOrder.modifierApplications,
    paidByItem: paymentBreakdown.paidByItem,
    remainingBalance: paymentBreakdown.remainingBalance,
  });
  if (!result.success) return { error: result.error, kind: "not_reserved" };

  // Notify only after stock is committed; a rolled-back order should not
  // trigger a registration notification. The registration activity lines
  // rode the batch itself, so this is a send-only queue: no second
  // registration log write happens here. The hash before passing on so the
  // renewal lookup uses the same blind index the paid path would carry
  // through Stripe session metadata.
  const siteTokenIndex = ctx.siteToken
    ? await hmacHash(ctx.siteToken)
    : undefined;
  // The typed free text travels with the notification, because the
  // strings table seals it to the owner key, which no notification can spend.
  const freeTexts = new Map(
    info.textAnswers.map(({ questionId, text }) => [questionId, text]),
  );
  await queueRegistrationSends(result.entries, {
    freeTexts,
    siteTokenIndex,
    source: "public",
  });
  return { kind: "reserved", token: result.token };
};

/** The pages a web order outcome can send the buyer back to. */
type PlacementPages = {
  /** The page the buyer submitted. */
  page: TicketCtx;
  /** The page listings plus the folded children. */
  folded: TicketCtx;
  /** Pre-fold single-parent thank-you URL, kept across the fold so a parent +
   * its folded children still redirects to the parent's configured URL. */
  thankYouUrl: string | null;
};

/** The page response for each web order outcome. */
const ticketPlacementResponses = ({
  folded,
  page,
  thankYouUrl,
}: PlacementPages): KindAnswers<
  TicketPlacement,
  Response | Promise<Response>
> => ({
  ...checkoutStartResponses((message) =>
    errorRedirect(ticketPageUrl(folded), message),
  ),
  not_reserved: ({ error }) => ticketFormErrorResponse(folded)(error),
  refused: ({ error }) => ticketFormErrorResponse(page)(error),
  reserved: ({ token }) =>
    redirectResponse(
      thankYouUrl || `/ticket/reserved?tokens=${encodeURIComponent(token)}`,
    ),
  sold_out: () => ticketFormErrorResponse(folded)(TICKETS_UNAVAILABLE_MESSAGE),
});

/** Answer a web order outcome. */
export const ticketPlacementResponse = (
  pages: PlacementPages,
  placement: TicketPlacement,
): Response | Promise<Response> =>
  ticketPlacementResponses(pages)[placement.kind](placement as never);

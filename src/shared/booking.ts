/**
 * Shared booking logic — context-independent core used by both
 * the web UI (public.ts) and the JSON API (api.ts).
 *
 * Takes validated inputs, returns a plain result object.
 * Callers handle input parsing/validation and response formatting.
 */

import { type PlacedOrder, placeOrder } from "#booking/place-order.ts";
import type { ChildAllocation } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  type CheckoutOutcome,
  startActiveCheckout,
} from "#payment/checkout-outcome.ts";
import { owedOrderForLedger } from "#shared/checkout-ledger.ts";
import { listPriceOrder, type PricedOrder } from "#shared/checkout-pricing.ts";
import { isPaymentsEnabled } from "#shared/config.ts";
import { pickContactInfo } from "#shared/contact-info.ts";
import { createFreeReservation } from "#shared/free-reservation.ts";
import {
  type CheckoutIntent,
  type CheckoutItem,
  checkoutItem,
} from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import { queueRegistrationSends } from "#shared/webhook/delivery.ts";
import type { WebhookAttendee } from "#shared/webhook.ts";
import type { ContactInfo, ListingWithCount } from "#types";

/** True when the listing still has spots for this quantity on this date (no
 * date for a date-less listing, whose capacity is one running total). */
export const listingHasSpots = (
  listing: Pick<ListingWithCount, "id" | "durationDays">,
  quantity: number,
  date: string | null | undefined,
): Promise<boolean> =>
  attendeesApi.hasAvailableSpots(
    listing.id,
    quantity,
    date,
    listing.durationDays,
  );

/** A stored API booking, or sold out when the write lost the race for the last
 * spots. */
export type ApiReservation =
  | { kind: "reserved"; attendee: WebhookAttendee }
  | { kind: "sold_out" };

/** How an API booking ended. Callers map each kind to their response. */
export type BookingResult = PlacedOrder<CheckoutOutcome, ApiReservation>;

/** Inputs shared by standalone and folded free or provider-less API bookings. */
type ApiOrderReservationInput = {
  allocations?: ChildAllocation[] | undefined;
  contact: ContactInfo;
  date: string | null;
  dayCount?: number | undefined;
  items: CheckoutItem[];
  listings: readonly { listing: ListingWithCount }[];
};

/**
 * Store a free or provider-less API order, then queue its registration sends.
 * An owed order posts the zeroed-total owed order so gross sale legs land in
 * the ledger at creation. A free order with payments on owes nothing.
 */
const reserveApiOrder = async (
  input: ApiOrderReservationInput,
  order: PricedOrder,
): Promise<ApiReservation> => {
  const paymentsEnabled = isPaymentsEnabled();
  const reservation = await createFreeReservation({
    ...input,
    ledgerOrder: owedOrderForLedger(order),
    modifierUsages: [],
    remainingBalance: paymentsEnabled ? 0 : order.tax.total,
  });
  if (!reservation.success) return { kind: "sold_out" };
  // Registration activity lines rode the atomic batch, so queue sends only.
  await queueRegistrationSends(reservation.entries, { source: "public" });
  return {
    attendee: requireValue(
      reservation.entries[0],
      "Reservation created no booking entry",
    ).attendee,
    kind: "reserved",
  };
};

/** Place a validated API booking: check spots and start checkout when paid, or
 *  store a free or provider-less reservation. Standalone, parent, and package
 *  API booking flows all complete through this one seam. */
export const placeApiOrder = (params: {
  baseUrl: string;
  dayCount?: number | undefined;
  hasSpots: () => Promise<boolean>;
  intent: CheckoutIntent;
  listings: readonly { listing: ListingWithCount }[];
  order: PricedOrder;
  total: number;
}): Promise<BookingResult> =>
  placeOrder({
    hasSpots: params.hasSpots,
    intent: params.intent,
    reserve: () =>
      reserveApiOrder(
        {
          allocations: params.intent.allocations,
          contact: pickContactInfo(params.intent),
          date: params.intent.date,
          dayCount: params.dayCount,
          items: params.intent.items,
          listings: params.listings,
        },
        params.order,
      ),
    startCheckout: () => startActiveCheckout(params.intent, params.baseUrl),
    total: params.total,
  });

/**
 * Place a single-listing booking: a checkout session when it is paid, or an
 * attendee created atomically when it is free or no provider is configured.
 */
export const processBooking = (
  listing: ListingWithCount,
  contact: ContactInfo,
  quantity: number,
  date: string | null,
  baseUrl: string,
  customUnitPrice?: number,
): Promise<BookingResult> => {
  const unitPrice = customUnitPrice ?? listing.unitPrice;
  const items = [checkoutItem(listing, quantity, unitPrice)];
  const intent: CheckoutIntent = {
    ...contact,
    date,
    items,
  };
  return placeApiOrder({
    baseUrl,
    hasSpots: () => listingHasSpots(listing, quantity, date),
    intent,
    listings: [{ listing }],
    order: listPriceOrder([{ listing, quantity, unitPrice }]),
    total: unitPrice * quantity,
  });
};

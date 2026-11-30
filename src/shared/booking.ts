/**
 * Shared booking logic — context-independent core used by both
 * the web UI (public.ts) and the JSON API (api.ts).
 *
 * Takes validated inputs, returns a plain result object.
 * Callers handle input parsing/validation and response formatting.
 */

import { type PlacedOrder, placeOrder } from "#booking/place-order.ts";
import { requirePublicStatusId } from "#db/attendee-statuses.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import { requiredMapValue } from "#fp";
import {
  type CheckoutOutcome,
  startActiveCheckout,
} from "#payment/checkout-outcome.ts";
import { apiCreateLedgerPoster } from "#shared/checkout-complete.ts";
import { listPriceOrder } from "#shared/checkout-pricing.ts";
import type { EmailEntry } from "#shared/email.ts";
import { singleListingAnswerIds } from "#shared/payment-helpers.ts";
import { checkoutItem } from "#shared/payments.ts";
import { logAndNotifyRegistration } from "#shared/webhook/delivery.ts";
import type { WebhookAttendee } from "#shared/webhook.ts";
import type { Attendee, ContactInfo, ListingWithCount } from "#types";

/** The notification entries for the booking rows a create just wrote: one per
 * real booking line, each paired with its listing. A quantity-0 ghost line
 * books nothing, so it never notifies. */
export const createdBookingEntries = (
  attendees: Attendee[],
  listingById: Map<number, ListingWithCount>,
): EmailEntry[] =>
  attendees
    .filter((attendee) => attendee.quantity > 0)
    .map((attendee) => ({
      attendee,
      listing: requiredMapValue(listingById, attendee.listing_id),
    }));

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

/** The single-listing facts that a reservation stores. */
type ListingBooking = {
  quantity: number;
  date: string | null;
  unitPrice: number;
};

/**
 * Store a free or provider-less single-listing booking. When the listing costs
 * money but no payment provider is configured, the booking is still accepted.
 * The full value is the amount owed, like a zero-deposit reservation. The
 * attendee starts in the public-default status, like the web free path, so a
 * booking with a balance always has a status.
 */
const reserveListing = async (
  listing: ListingWithCount,
  contact: ContactInfo,
  { quantity, date, unitPrice }: ListingBooking,
): Promise<ApiReservation> => {
  const order = listPriceOrder([{ listing, quantity, unitPrice }]);
  const remainingBalance = order.tax.total;
  const result = await attendeesApi.createAttendeeAtomic(
    {
      ...contact,
      bookings: [
        {
          date,
          durationDays: listing.durationDays,
          listingId: listing.id,
          quantity,
        },
      ],
      remainingBalance,
      statusId: await requirePublicStatusId(),
    },
    apiCreateLedgerPoster(order, { adjustments: [], payments: [] }),
  );

  if (!result.success) {
    return { kind: "sold_out" };
  }

  await logAndNotifyRegistration(
    [{ attendee: result.attendees[0]!, listing }],
    {
      source: "public",
    },
  );
  return { attendee: result.attendees[0]!, kind: "reserved" };
};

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
  answerIds?: number[],
): Promise<BookingResult> => {
  const unitPrice = customUnitPrice ?? listing.unitPrice;
  const intent = {
    ...contact,
    date,
    items: [checkoutItem(listing, quantity, unitPrice)],
    listingAnswerIds: singleListingAnswerIds(listing.id, answerIds),
  };
  return placeOrder({
    hasSpots: () => listingHasSpots(listing, quantity, date),
    intent,
    reserve: () =>
      reserveListing(listing, contact, { date, quantity, unitPrice }),
    startCheckout: () => startActiveCheckout(intent, baseUrl),
    total: unitPrice * quantity,
  });
};

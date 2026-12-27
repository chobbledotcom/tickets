/**
 * Scan handler for signed booking QR links.
 *
 * Verifies a signed token. On success, either skips straight to Stripe
 * checkout, or renders the normal booking page with the token's values
 * pre-filled. The skip needs a token with a name + value, and a listing
 * that requires no extra fields or questions.
 */

import { buildTicketListing, quantityBelowMin } from "#booking/model.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import { getGroupRemainingForListing } from "#db/attendees/capacity/groups.ts";
import { combinePageParts, knownPart } from "#db/fill-together.ts";
import {
  listingChildren,
  nonStandaloneChildIdsPart,
  readWithListingLinks,
} from "#db/listing-parents.ts";
import { getListingWithCountBySlug } from "#db/listings/records.ts";
import { isRegistrationClosed } from "#features/format.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
import { publicPageResponse } from "#features/response.ts";
import { subscriptionOrderError } from "#features/subscriptions/checkout-rules.ts";
import { getSearchParam } from "#features/url.ts";
import { t } from "#i18n";
import { capacityDateFor, countsPerDate } from "#shared/capacity-rules.ts";
import { priceCheckout } from "#shared/checkout-pricing.ts";
import { saleProviderOrNull } from "#shared/config.ts";
import { getBookableStartDates } from "#shared/dates.ts";
import {
  type CheckoutIntent,
  checkoutItem,
  paymentsApi,
} from "#shared/payments.ts";
import { listingSupportsDirectCheckout } from "#shared/qr.ts";
import { type QrBookPayload, verifyQrBookToken } from "#shared/qr-token.ts";
import {
  qrBookCheckoutErrorPage,
  qrBookErrorPage,
} from "#templates/public/errors.tsx";
import type {
  BookingPrefill,
  TicketPrefill,
} from "#templates/public/reservations/types.ts";
import type { ListingWithCount } from "#types";
import { runCheckoutFlow } from "./ticket-payment.ts";
import { handleTicket } from "./ticket-submit.ts";

const errorResponse = (slug: string, status: number): Promise<Response> =>
  publicPageResponse(() => qrBookErrorPage(slug), status);

/** QR error with no fallback booking link for a child that cannot be booked
 * alone. */
const noPageErrorResponse = (status: number): Promise<Response> =>
  publicPageResponse(() => qrBookErrorPage(null), status);

/** Build per-listing prefill entries from a QR payload */
const buildListingPrefills = (
  listingId: number,
  payload: QrBookPayload,
): Map<number, TicketPrefill> =>
  new Map([
    [
      listingId,
      { customPriceMinor: payload.v, exactQuantity: true, quantity: payload.q },
    ],
  ]);

/** Build the booking prefill context for the ticket page */
const buildPrefill = (
  listing: ListingWithCount,
  payload: QrBookPayload,
  token: string,
): BookingPrefill => ({
  date: payload.d,
  listings: buildListingPrefills(listing.id, payload),
  name: payload.n,
  token,
});

/** Check whether the scan can skip straight to Stripe checkout.
 * Prerequisites enforced by the caller: the listing is loaded, and for daily
 * listings the payload date is a bookable date. */
const canSkipToCheckout = async (
  listing: ListingWithCount,
  payload: QrBookPayload,
): Promise<boolean> => {
  if (!payload.n || payload.v < 0) return false;
  // A site with no configured payment provider falls through to the booking
  // form so the buyer can reserve an owed booking.
  if (paymentsApi.getConfiguredProvider() === null) return false;
  // A zero-amount non-subscription scan falls through to the booking form for
  // a free booking. Subscription listings keep their refusal in skipToCheckout.
  if (payload.v === 0 && listing.recurringPrice === 0) return false;
  // A token minted before an owner raised the minimum carries a quantity the
  // listing no longer sells. Never skip to a fixed-price checkout with it —
  // the booking form re-derives the valid choices and lets the buyer pick.
  if (quantityBelowMin(payload.q, listing.minQuantity)) return false;
  // The same staleness runs the other way. If an owner lowers the maximum, an
  // older token carries a quantity the listing no longer sells.
  if (payload.q > listing.maxQuantity) return false;
  // Customisable listings are priced by a chosen day count. The visitor must
  // use the booking form to select it instead of skipping to a fixed price.
  if (listing.customisableDays) return false;
  return await listingSupportsDirectCheckout(listing);
};

/** Validate a daily-listing booking date against available dates (minus holidays).
 * Customisable listings use single-day availability because the span is picked
 * on the booking form. An individually-bookable start is not over-restricted. */
const isDailyDateBookable = (
  listing: ListingWithCount,
  date: string,
  holidays: Holiday[],
): boolean =>
  date !== "" && getBookableStartDates(listing, holidays).includes(date);

/** Construct a CheckoutIntent for a single-listing direct-to-Stripe booking */
const buildCheckoutIntent = (
  listing: ListingWithCount,
  payload: QrBookPayload,
): CheckoutIntent => ({
  address: "",
  date: capacityDateFor(listing.listingType, payload.d),
  email: "",
  items: [checkoutItem(listing, payload.q, payload.v)],
  name: payload.n,
  phone: "",
  special_instructions: "",
});

/** Redirect directly to Stripe checkout using the signed values. Pass the
 * payment flow's error straight to the page so the visitor sees why it failed.
 * This covers both a provider 400 refusal and a failed session 500. */
const skipToCheckout = async (
  request: Request,
  listing: ListingWithCount,
  payload: QrBookPayload,
): Promise<Response> => {
  const intent = buildCheckoutIntent(listing, payload);
  const onError = (msg: string, status: number) =>
    publicPageResponse(
      () => qrBookCheckoutErrorPage(listing.slug, msg),
      status,
    );
  if (isRegistrationClosed(listing)) {
    return onError(t("public.ticket.registration_closed"), 400);
  }
  const hasSpots = await attendeesApi.checkBatchAvailability(
    [
      {
        durationDays: listing.durationDays,
        listingId: listing.id,
        quantity: payload.q,
      },
    ],
    intent.date,
  );
  if (!hasSpots) return onError(t("public.sold_out"), 400);
  const refusal = subscriptionOrderError(
    saleProviderOrNull(),
    intent,
    priceCheckout(intent).total,
  );
  if (refusal !== null) return onError(refusal, 400);
  return runCheckoutFlow(
    `qr-book listing=${listing.id}`,
    request,
    intent,
    onError,
  );
};

/** Whether the scanned parent has any required child. Its QR must not skip
 * straight to checkout because parent-only metadata omits required children.
 * Falling back to the form runs `prepareOrder`, which folds the child in. */
const parentHasChildren = async (listing: ListingWithCount): Promise<boolean> =>
  (await listingChildren.getIds(listing.id)).length > 0;

const loadQrBookingLinks = (listing: ListingWithCount) => {
  const ids = [listing.id];
  const groupKeys = countsPerDate(listing.listingType) ? [] : ids;
  const holidays =
    listing.listingType === "daily"
      ? activeHolidaysPart()
      : knownPart<Holiday[]>([]);
  return readWithListingLinks({
    groupKeys,
    ids,
    part: combinePageParts(
      {
        blocked: nonStandaloneChildIdsPart(ids),
        holidays,
      },
      ({ blocked, holidays }) => ({ blocked, holidays }),
    ),
  });
};

/** Once the token is verified and the listing loaded, render or redirect */
const dispatchVerified = async (
  request: Request,
  slug: string,
  token: string,
  payload: QrBookPayload,
  listing: ListingWithCount,
  holidays: Holiday[],
): Promise<Response> => {
  if (
    listing.listingType === "daily" &&
    !isDailyDateBookable(listing, payload.d, holidays)
  ) {
    return errorResponse(slug, 400);
  }
  if (
    !(await parentHasChildren(listing)) &&
    (await canSkipToCheckout(listing, payload))
  ) {
    return skipToCheckout(request, listing, payload);
  }
  const ticketListing = buildTicketListing(
    listing,
    isRegistrationClosed(listing),
    await getGroupRemainingForListing(listing),
  );
  const prefill = buildPrefill(listing, payload, token);
  return handleTicket({
    listings: [ticketListing],
    prefill,
    request,
    slugs: [slug],
  });
};

/** GET /ticket/:slug/qr-book */
export const handleQrBookGet = async (
  request: Request,
  params: { slug: string },
): Promise<Response> => {
  const { slug } = params;
  const token = getSearchParam(request, "t");
  if (!token) return errorResponse(slug, 400);
  const payload = await verifyQrBookToken(slug, token);
  if (!payload) return errorResponse(slug, 400);
  const listing = await getListingWithCountBySlug(slug);
  if (!listing?.active) return errorResponse(slug, 404);
  // A booking can never start from a non-standalone child. Without this check,
  // a signed QR for one can skip straight to checkout for it alone.
  const { blocked, holidays } = await loadQrBookingLinks(listing);
  if (blocked.size > 0) {
    return noPageErrorResponse(404);
  }
  return dispatchVerified(request, slug, token, payload, listing, holidays);
};

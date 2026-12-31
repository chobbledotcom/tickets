import { bookingError } from "#booking/form.ts";
import { processBooking } from "#booking/index.ts";
import { quantityBelowMin } from "#booking/model.ts";
import { anyNonStandaloneChild } from "#db/listing-parents.ts";
import { apiError } from "#features/api/cors.ts";
import { processParentApiBooking } from "#features/api/folded-booking.ts";
import {
  bookingResultResponse,
  checkBookingRateLimit,
  readBookingBody,
  resolveCustomPrice,
  validateApiContact,
  withActiveListing,
  withApiBody,
} from "#features/api/helpers.ts";
import {
  type ListingBookingBody,
  ListingBookingBodySchema,
} from "#features/api/request-schemas.ts";
import { getActiveHolidays } from "#features/holidays/db.ts";
import { isRegistrationClosed } from "#features/http/format.ts";
import { getBaseUrl } from "#features/http/url.ts";
import { parentRequiresChild } from "#features/public/page-listings.ts";
import { countsPerDate } from "#shared/capacity/rules.ts";
import { getAvailableDates } from "#shared/dates/index.ts";
import { isPaidListing, type ListingWithCount } from "#types";

/** Check a booking's quantity against the listing and resolve its date.
 * Listings booked per date must submit an available date. Date-less listings
 * (whose capacity is one running total) resolve to a null date. Returns a 400
 * response for a quantity out of range or a missing/unavailable date. Shared
 * by the standalone and parent booking paths. */
const resolveQuantityAndDate = async (
  listing: ListingWithCount,
  { date, quantity }: ListingBookingBody,
): Promise<{ quantity: number; date: string | null } | Response> => {
  if (quantityBelowMin(quantity, listing.minQuantity)) {
    return apiError(bookingError.belowMinimumQuantity(listing.minQuantity));
  }
  if (quantity > listing.maxQuantity) {
    return apiError(bookingError.aboveMaximumQuantity(listing.maxQuantity));
  }
  if (!countsPerDate(listing.listingType)) {
    return { date: null, quantity };
  }
  const availableDates = getAvailableDates(listing, await getActiveHolidays());
  if (date === null || !availableDates.includes(date)) {
    return apiError(bookingError.invalidDate);
  }
  return { date, quantity };
};

/** POST /api/listings/:slug/book — create a booking */
export const handleBook = withActiveListing(async (request, listing) => {
  // A booking can never start from a non-standalone child: such a child is
  // only bookable through one of its parents. Reject it as a direct API
  // entry. A `bookable_alone` child has its own page/API eligibility, so it
  // books directly here.
  if (await anyNonStandaloneChild([listing.id])) {
    return apiError("This listing must be booked through its parent listing.");
  }

  const limited = await checkBookingRateLimit();
  if (limited) return limited;

  if (isRegistrationClosed(listing)) {
    return apiError("Registration is closed");
  }

  return withApiBody(request, async (raw) => {
    const body = readBookingBody(ListingBookingBodySchema, raw);
    if (body instanceof Response) return body;

    // Resolve the booking quantity + date once, shared by the parent and standalone
    // paths so neither re-derives it (and the JSON contract reads one way).
    const qtyAndDate = await resolveQuantityAndDate(listing, body);
    if (qtyAndDate instanceof Response) return qtyAndDate;
    const { quantity, date } = qtyAndDate;

    // A parent requires the buyer to choose its children: fold the
    // submitted `children` into a multi-item order. Booking the parent
    // alone bypasses the gate.
    if (await parentRequiresChild(listing.id)) {
      return processParentApiBooking(request, listing, body, quantity, date);
    }

    // Customisable-days listings are priced by a chosen day count, which this
    // endpoint does not accept. Booking them here can charge the wrong
    // amount, so they must be booked through the website form.
    if (listing.customisableDays) {
      return apiError("This listing must be booked through the website.");
    }

    const contact = validateApiContact(
      body,
      listing.fields,
      isPaidListing(listing),
    );
    if (contact instanceof Response) return contact;

    const customUnitPrice = resolveCustomPrice(listing, body.customPrice);
    if (customUnitPrice instanceof Response) return customUnitPrice;

    return bookingResultResponse(
      await processBooking(
        listing,
        contact,
        quantity,
        date,
        getBaseUrl(request),
        customUnitPrice,
      ),
    );
  });
});

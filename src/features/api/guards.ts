import type { TicketListing } from "#booking/model.ts";
import { apiError } from "#features/api/cors.ts";
import { LISTING_NOT_FOUND, withActiveListing } from "#features/api/helpers.ts";
import type { Holiday } from "#features/holidays/db.ts";
import { loadDiscovery } from "#features/public/discovery.ts";
import { ticketListingWithCapacity } from "#features/public/ticket-listings.ts";
import type { ListingWithCount } from "#types";

export type ListingChoices = {
  listing: ListingWithCount;
  children: TicketListing[];
  holidays: Holiday[];
  isSoldOutParent: boolean;
  remaining: number | undefined;
};

/** Both endpoints use the same child links. Only detail needs the parent's
 * group total. Availability checks the requested date and quantity instead. */
export const withGuardedListing = (
  view: "detail" | "availability",
  handler: (request: Request, choices: ListingChoices) => Promise<Response>,
) =>
  withActiveListing(async (request, listing) => {
    const { childrenByParent, classification, holidays, stock } =
      await loadDiscovery(
        [listing],
        view === "detail" ? "displayed" : "linked",
      );
    if (classification.nonStandaloneChildIds.has(listing.id)) {
      return apiError(LISTING_NOT_FOUND, 404);
    }
    const children = childrenByParent.get(listing.id) ?? [];
    return handler(request, {
      children: children.map(ticketListingWithCapacity(stock.ownRemaining)),
      holidays,
      isSoldOutParent: classification.soldOutParentIds.has(listing.id),
      listing,
      remaining: stock.ownRemaining.get(listing.id),
    });
  });

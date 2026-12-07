/**
 * The listing cards a public discovery page shows: the ticket listings with
 * their group capacity, the sold-out projection, and each listing's selected
 * attributes. Both /listings and one category page read this shape.
 */

import type { TicketListing } from "#booking/model.ts";
import {
  getSelectedAttributesForListings,
  type ListingAttributesById,
} from "#db/attributes.ts";
import type { ListingWithCount } from "#types";
import {
  applyParentSoldOut,
  type DiscoveryClassification,
} from "./discovery.ts";
import { buildTicketListingsWithGroupCapacity } from "./ticket-listings.ts";

export const buildPublicListingCards = async (
  listings: ListingWithCount[],
  classification: DiscoveryClassification,
): Promise<{
  attributesByListing: ListingAttributesById;
  listings: TicketListing[];
}> => {
  const [ticketListings, attributesByListing] = await Promise.all([
    buildTicketListingsWithGroupCapacity(listings),
    getSelectedAttributesForListings(listings.map((listing) => listing.id)),
  ]);
  return {
    attributesByListing,
    listings: applyParentSoldOut(ticketListings, classification),
  };
};

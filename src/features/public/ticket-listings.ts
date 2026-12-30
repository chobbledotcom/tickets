import { buildTicketListing, type TicketListing } from "#booking/model.ts";
import {
  getGroupRemainingByListingId,
  remainingByListingFromGroups,
} from "#db/attendees/capacity/groups.ts";
import { isRegistrationClosed } from "#features/http/format.ts";
import { uniqueBy } from "#fp";
import type { ListingWithCount } from "#types";

export const distinctListings = uniqueBy(
  (listing: ListingWithCount) => listing.id,
);

/** Shared members keep their first place and count once in a capacity read. */
export const listingBatch = (rows: ListingWithCount[]) => {
  const all = distinctListings(rows);
  return { all, ids: all.map((listing) => listing.id) };
};

export const ticketListingWithCapacity =
  (remaining: ReadonlyMap<number, number>) =>
  (listing: ListingWithCount): TicketListing =>
    buildTicketListing(
      listing,
      isRegistrationClosed(listing),
      remaining.get(listing.id),
    );

export const buildTicketListingsWithGroupCapacity = async (
  listings: ListingWithCount[],
  groupRemainingByGroupId?: ReadonlyMap<number, number>,
): Promise<TicketListing[]> => {
  const groupRemaining = groupRemainingByGroupId
    ? await remainingByListingFromGroups(listings, groupRemainingByGroupId)
    : await getGroupRemainingByListingId(listings);
  return listings.map(ticketListingWithCapacity(groupRemaining));
};

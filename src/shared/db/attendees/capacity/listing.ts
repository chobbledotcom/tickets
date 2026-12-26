import { knownPart, type PagePart } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import type { ListingWithCount } from "#types";

/** Load one listing and use it, or return the caller's documented missing
 * result. The shared singular path behind capacity methods that otherwise work
 * on arrays. */
export const useListingById = async <Result>(
  listingId: number,
  missing: Result,
  useListing: (listing: ListingWithCount) => Promise<Result>,
): Promise<Result> => {
  const listing = await getListingWithCount(listingId);
  return listing ? useListing(listing) : missing;
};

/** Empty per-day counts for groups with no dated demand. */
export const emptyDailyCountsPart = () =>
  knownPart(new Map<number, Map<string, number>>());

/** Skip the date queries if no listing or group needs a count. */
export const dailyCountsPart = (
  ids: number[],
  read: (ids: number[]) => PagePart<Map<number, Map<string, number>>>,
) =>
  ids.length ? read(ids) : knownPart(new Map<number, Map<string, number>>());

/** Group membership for a set of listings. */
export const getListingGroupMembership = (
  listings: readonly { id: number }[],
): Promise<Map<number, number[]>> =>
  listingGroups.getIdsByKeys(listings.map((listing) => listing.id));

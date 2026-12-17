/**
 * Listing sorting and catalog loaders built on `#shared/catalog-order.ts`.
 */

import { groupListings } from "#db/groups/table.ts";
import { getAllGroupNames } from "#db/groups.ts";
import { getActiveHolidays, type Holiday } from "#db/holidays.ts";
import { getAllListings } from "#db/listings/records.ts";
import {
  listingSortKey,
  type OrderedListing,
  sortByCatalogKey,
} from "#shared/catalog-order.ts";
import type { ListingWithCount } from "#types";

export type { ListingWithCount };

/**
 * Sort listings in unified 3-tier order. Takes anything carrying the values the
 * order is built from, so a narrow picker read sorts the same way a full
 * listing record does.
 */
export const sortListings = <T extends OrderedListing>(
  listings: T[],
  holidays: Holiday[],
): T[] =>
  sortByCatalogKey(listings, (listing) => listingSortKey(listing, holidays));

/** Load all listings with holidays and return them sorted. With a filter,
 * only the listings it keeps are returned. Without one, every listing is
 * returned. */
export const loadSortedListings = async (
  keepListing: (listing: ListingWithCount) => boolean = () => true,
): Promise<{ listings: ListingWithCount[]; holidays: Holiday[] }> => {
  const [allListings, holidays] = await Promise.all([
    getAllListings(),
    getActiveHolidays(),
  ]);
  const listings = sortListings(allListings.filter(keepListing), holidays);
  return { holidays, listings };
};

/** Every listing and every group name, the two catalogs a page that filters
 * by group reads together. */
export const loadListingsAndGroupNames = (): Promise<
  [ListingWithCount[], Map<number, string>]
> => Promise.all([getAllListings(), getAllGroupNames()]);

/** One group's member listing ids, inactive members included, as a set — the
 * shape the pages filter their loaded listings with. */
export const groupMemberIds = async (
  groupId: number,
): Promise<ReadonlySet<number>> => new Set(await groupListings.getIds(groupId));

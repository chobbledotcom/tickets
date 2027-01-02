/**
 * Listing sorting and catalog loaders built on `#shared/catalog-order.ts`.
 */

import { readPage } from "#db/fill-together.ts";
import { groupListings } from "#db/groups/table.ts";
import { allListingsPart } from "#db/listings/records.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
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

export const loadSortedListings = async (): Promise<ListingWithCount[]> => {
  const { holidays, listings } = await readPage({
    holidays: activeHolidaysPart(),
    listings: allListingsPart(),
  });
  return sortListings(listings, holidays);
};

/** One group's member listing ids, inactive members included, as a set — the
 * shape the pages filter their loaded listings with. */
export const groupMemberIds = async (
  groupId: number,
): Promise<ReadonlySet<number>> => new Set(await groupListings.getIds(groupId));

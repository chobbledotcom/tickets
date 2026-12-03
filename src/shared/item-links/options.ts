/** The link targets an admin can pick, and which ones belong to public Site
 *  content. The image library and the review form offer the same list. */

import { getAllGroupNames } from "#db/groups.ts";
import { getActiveHolidays } from "#db/holidays.ts";
import { getAllListingLinkOptions } from "#db/listings/catalog.ts";
import { getNewsPostNames } from "#db/news-posts.ts";
import { sitePages } from "#db/site-pages.ts";
import { mapParallel } from "#fp";
import { sortListings } from "#shared/sort-listings.ts";
import { type AdminLevel, isSiteRole } from "#types";
import {
  type ItemLinkOption,
  type ItemLinkType,
  ItemLinkTypeSchema,
  isSiteContentItemLinkType,
} from "./target.ts";

const listingOptions = async (): Promise<ItemLinkOption[]> => {
  const listings = await getAllListingLinkOptions();
  const holidays = listings.some((listing) => listing.listingType === "daily")
    ? await getActiveHolidays()
    : [];
  return sortListings(listings, holidays).map((listing) => ({
    active: listing.active,
    id: listing.id,
    label: listing.name,
    type: "listing" as const,
  }));
};

const newestOptions = (
  type: ItemLinkType,
  names: ReadonlyMap<number, string>,
): ItemLinkOption[] => {
  const options = Array.from(names, ([id, label]) => ({
    active: true,
    id,
    label,
    type,
  }));
  return options.toSorted((left, right) => right.id - left.id);
};

const loadOptions: Record<ItemLinkType, () => Promise<ItemLinkOption[]>> = {
  group: async () => newestOptions("group", await getAllGroupNames()),
  listing: listingOptions,
  news: async () => newestOptions("news", await getNewsPostNames()),
  page: async () =>
    (await sitePages.getAll()).map(({ id, name }) => ({
      active: true,
      id,
      label: name,
      type: "page",
    })),
};

/** The link targets this session can manage. News posts and pages are
 *  Site-gated (owner + editor): a manager never sees them here. */
export const itemLinkOptions = async (
  adminLevel: AdminLevel,
): Promise<ItemLinkOption[]> => {
  const kinds = ItemLinkTypeSchema.options;
  const allowed = isSiteRole(adminLevel)
    ? kinds
    : kinds.filter((kind) => !isSiteContentItemLinkType(kind));
  const options = await mapParallel((type: ItemLinkType) =>
    loadOptions[type](),
  )(allowed);
  return options.flat();
};

/** The link targets an admin can pick, and which ones belong to public Site
 *  content. The image library and the review form offer the same list. */

import { getAllGroupNames } from "#db/groups.ts";
import {
  getAllListingLinkOptions,
  type ListingLinkOption,
} from "#db/listings/catalog.ts";
import { getNewsPostNames } from "#db/news-posts.ts";
import { sitePages } from "#db/site-pages.ts";
import { type AdminLevel, isSiteRole } from "#types";
import type { ItemLinkOption, ItemLinkType } from "./target.ts";

/** Options of one always-active type from (id, label) pairs. Groups, news
 *  posts, and pages have no deactivated state. */
const activeOptionsOfType =
  (type: ItemLinkType) =>
  (entries: Iterable<readonly [number, string]>): ItemLinkOption[] =>
    [...entries].map(([id, label]) => ({ active: true, id, label, type }));

/** The listings page order: the operator's place, then the decrypted name.
 *  The sort is stable, so equal names keep their id order. */
const compareListingOptions = (
  left: ListingLinkOption,
  right: ListingLinkOption,
): number => {
  if (left.sortOrder !== right.sortOrder) {
    return left.sortOrder - right.sortOrder;
  }
  return left.name.localeCompare(right.name);
};

const listingOptions = async (): Promise<ItemLinkOption[]> => {
  const listings = await getAllListingLinkOptions();
  return listings.toSorted(compareListingOptions).map((listing) => ({
    active: listing.active,
    id: listing.id,
    label: listing.name,
    type: "listing" as const,
  }));
};

/** Newest record first. The link tables store no edit time, so the highest id
 *  (the most recent row) leads. */
const compareNewest = (left: ItemLinkOption, right: ItemLinkOption): number => {
  // The newest row has the highest id.
  return right.id - left.id;
};

const newestFirst = (options: ItemLinkOption[]): ItemLinkOption[] =>
  options.toSorted(compareNewest);

const groupOptions = async (): Promise<ItemLinkOption[]> =>
  newestFirst(activeOptionsOfType("group")(await getAllGroupNames()));

/** News and page options: the Site-gated content types, shown only to a Site
 *  role. Pages keep the order the operator sets on the pages page. */
const siteContentOptions = async (): Promise<ItemLinkOption[]> => [
  ...newestFirst(activeOptionsOfType("news")(await getNewsPostNames())),
  ...activeOptionsOfType("page")(
    (await sitePages.getAll()).map((page) => [page.id, page.name] as const),
  ),
];

/** The link targets this session can manage. News posts and pages are
 *  Site-gated (owner + editor): a manager never sees them here. */
export const itemLinkOptions = async (
  adminLevel: AdminLevel,
): Promise<ItemLinkOption[]> => [
  ...(await listingOptions()),
  ...(await groupOptions()),
  ...(isSiteRole(adminLevel) ? await siteContentOptions() : []),
];

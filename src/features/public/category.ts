/**
 * GET /category/:slug - one public category page.
 */

import {
  categoryGroupLinks,
  categoryListingLinks,
  getAllCategories,
  getCategoryBySlug,
} from "#db/categories.ts";
import { getGroupsInOrder } from "#db/groups.ts";
import { getActiveHolidays } from "#db/holidays.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import { compact } from "#fp";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { defineRoutes, type TypedRouteHandler } from "#routes/router.ts";
import { categoryChildren } from "#shared/category-tree.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import { categoryPage } from "#templates/public/category-page.tsx";
import { childCardState } from "#templates/public/listing-cards.tsx";
import type { Category, GroupWithMembers, ListingWithCount } from "#types";
import { classifyForDiscovery } from "./discovery.ts";
import {
  addCatalogPageImageUrls,
  decidePublicGroups,
  loadGroupCardImages,
  soldOutPackageIds,
} from "./group-liveness.ts";
import {
  buildPublicListingCards,
  loadPublicDateFilter,
} from "./public-listing-cards.ts";
import { publicNavProps } from "./site-nav.ts";

/** Active, non-hidden listings of one category, in the category's stored order. */
const loadPublicCategoryListings = async (
  categoryId: number,
): Promise<ListingWithCount[]> =>
  compact(
    await getListingsWithCountsByIds(
      await categoryListingLinks.itemIdsForCategory(categoryId),
    ),
  ).filter(isPublicListing);

/** Non-hidden, bookable groups of one category, in the category's stored order. */
const loadPublicCategoryGroups = async (
  categoryId: number,
): Promise<GroupWithMembers[]> =>
  decidePublicGroups(
    await getGroupsInOrder(
      await categoryGroupLinks.itemIdsForCategory(categoryId),
    ),
    "bookable",
  );

/** Load the category tree, public listings, and bookable groups of one category. */
export const loadPublicCategoryContents = async (
  categoryId: number,
): Promise<{
  allCategories: Category[];
  groups: GroupWithMembers[];
  listings: ListingWithCount[];
}> => {
  const [allCategories, listings, groups] = await Promise.all([
    getAllCategories(),
    loadPublicCategoryListings(categoryId),
    loadPublicCategoryGroups(categoryId),
  ]);
  return { allCategories, groups, listings };
};

export const handlePublicCategory: TypedRouteHandler<"GET /category/:slug"> = (
  request,
  { slug },
) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const category = await getCategoryBySlug(slug);
    if (category === null) return notFoundResponse();
    const [{ allCategories, groups: publicGroups, listings: rows }, nav] =
      await Promise.all([
        loadPublicCategoryContents(category.id),
        publicNavProps(null, category.id),
      ]);
    const [classification, { dateFilter, requestedDate, unavailableOnDate }] =
      await Promise.all([
        classifyForDiscovery(rows),
        loadPublicDateFilter(
          request,
          rows,
          getActiveHolidays,
          publicGroups.flatMap(({ members }) => members),
        ),
      ]);
    const groups = publicGroups.map(({ group }) => group);
    const soldOutPackages = soldOutPackageIds(publicGroups, unavailableOnDate);
    const galleryView = settingsRead.listingMode === "image";
    const [{ attributesByListing, listings }, groupImages] = await Promise.all([
      buildPublicListingCards(rows, classification),
      loadGroupCardImages(galleryView, groups),
    ]);
    await addCatalogPageImageUrls(rows, groups, category.description);
    return htmlResponse(
      categoryPage({
        attributesByListing,
        category,
        childCategories: categoryChildren(allCategories, category.id),
        childStateOf: childCardState(
          classification.nonStandaloneChildIds,
          classification.addOnChildIds,
        ),
        dateFilter,
        galleryView,
        groupView: {
          groups,
          images: groupImages,
          soldOutPackageIds: soldOutPackages,
        },
        listings,
        nav,
        requestedDate,
        websiteTitle: settingsRead.websiteTitle,
      }),
    );
  });

export const categoryRoutes = defineRoutes({
  "GET /category/:slug": handlePublicCategory,
});

/**
 * GET /category/:slug - one public category page.
 */

import {
  getAllCategories,
  getCategoryBySlug,
  getCategoryLinkIds,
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
import { decidePublicGroups } from "./group-liveness.ts";
import { loadCatalogPageCards } from "./public-listing-cards.ts";
import { publicNavProps } from "./site-nav.ts";

/** Load the category tree, public listings, and bookable groups of one category. */
export const loadPublicCategoryContents = async (categoryId: number) => {
  const { groupIds, listingIds } = await getCategoryLinkIds(categoryId);
  const [allCategories, listingRows, groupRows] = await Promise.all([
    getAllCategories(),
    getListingsWithCountsByIds(listingIds),
    getGroupsInOrder(groupIds),
  ]);
  return {
    allCategories,
    groups: await decidePublicGroups(groupRows, "bookable"),
    listings: compact(listingRows).filter(isPublicListing),
  };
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
    const cards = await loadCatalogPageCards(
      request,
      rows,
      publicGroups,
      getActiveHolidays,
      category.description,
    );
    return htmlResponse(
      categoryPage({
        ...cards,
        category,
        childCategories: categoryChildren(allCategories, category.id),
        nav,
        websiteTitle: settingsRead.websiteTitle,
      }),
    );
  });

export const categoryRoutes = defineRoutes({
  "GET /category/:slug": handlePublicCategory,
});

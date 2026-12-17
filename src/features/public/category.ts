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
import { isPublicListing } from "#shared/listing-visibility.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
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

export const handlePublicCategory: TypedRouteHandler<
  typeof PUBLIC_PAGES.category.get
> = (request, { slug }) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const category = await getCategoryBySlug(slug);
    if (category === null) return notFoundResponse();
    const [{ groups: publicGroups, listings: rows }, nav, holidays] =
      await Promise.all([
        loadPublicCategoryContents(category.id),
        publicNavProps(null, category.id),
        getActiveHolidays(),
      ]);
    const cards = await loadCatalogPageCards(
      request,
      rows,
      publicGroups,
      holidays,
      category.description,
      false,
    );
    return htmlResponse(
      categoryPage({
        ...cards,
        category,
        nav,
        websiteTitle: settingsRead.websiteTitle,
      }),
    );
  });

export const categoryRoutes = defineRoutes({
  [PUBLIC_PAGES.category.get]: handlePublicCategory,
});

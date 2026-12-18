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
import { decidePublicGroupsAndClassification } from "./group-liveness.ts";
import {
  loadCatalogPageCards,
  startCardReads,
} from "./public-listing-cards.ts";
import { publicNavProps } from "./site-nav.ts";

/** Load the category tree, public listings, and bookable groups of one
 *  category, with the one classification its cards and listings share. */
export const loadPublicCategoryContents = async (categoryId: number) => {
  const { groupIds, listingIds } = await getCategoryLinkIds(categoryId);
  const [allCategories, listingRows, groupRows] = await Promise.all([
    getAllCategories(),
    getListingsWithCountsByIds(listingIds),
    getGroupsInOrder(groupIds),
  ]);
  const listings = compact(listingRows).filter(isPublicListing);
  // Start the card reads beside the group decision that still runs.
  const cardReads = startCardReads(Promise.resolve({ listings }));
  // The card reads must not outlive the decision unobserved.
  const [loaded] = await Promise.all([
    decidePublicGroupsAndClassification(groupRows, {
      gate: "bookable",
      listings: Promise.resolve(listings),
    }),
    cardReads,
  ]);
  return {
    allCategories,
    cardReads,
    classification: loaded.classification,
    groups: loaded.groups,
    listings,
  };
};

export const handlePublicCategory: TypedRouteHandler<
  typeof PUBLIC_PAGES.category.get
> = (request, { slug }) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const category = await getCategoryBySlug(slug);
    if (category === null) return notFoundResponse();
    const [
      { cardReads, groups: publicGroups, listings: rows, classification },
      nav,
      holidays,
    ] = await Promise.all([
      loadPublicCategoryContents(category.id),
      publicNavProps(null, { activeCategoryId: category.id }),
      getActiveHolidays(),
    ]);
    const cards = await loadCatalogPageCards(
      request,
      cardReads,
      rows,
      publicGroups,
      holidays,
      category.description,
      false,
      classification,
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

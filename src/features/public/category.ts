/**
 * GET /category/:slug - one public category page.
 */

import { getCategoryBySlug, getCategoryLinkIds } from "#db/categories.ts";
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

const loadCategoryCandidates = async (categoryId: number) => {
  const { groupIds, listingIds } = await getCategoryLinkIds(categoryId);
  const [rows, candidates] = await Promise.all([
    getListingsWithCountsByIds(listingIds),
    getGroupsInOrder(groupIds),
  ]);
  return { candidates, listings: compact(rows).filter(isPublicListing) };
};

/** Only the HTML page needs card attributes. It can start those reads
 * before the decision on which groups to show. */
export const publicCategoryReads = (categoryId: number) => {
  const contents = loadCategoryCandidates(categoryId);
  const classified = async () => {
    const rows = await contents;
    const decision = await decidePublicGroupsAndClassification(rows);
    return { listings: rows.listings, ...decision };
  };
  return { classified, contents };
};

export const handlePublicCategory: TypedRouteHandler<
  typeof PUBLIC_PAGES.category.get
> = (request, { slug }) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const category = await getCategoryBySlug(slug);
    if (category === null) return notFoundResponse();
    const { contents, classified } = publicCategoryReads(category.id);
    const [
      cardReads,
      { listings: rows, groups: publicGroups, classification },
      nav,
      holidays,
    ] = await Promise.all([
      startCardReads(contents),
      classified(),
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

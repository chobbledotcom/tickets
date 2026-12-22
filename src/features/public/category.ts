/**
 * GET /category/:slug - one public category page.
 */

import { getCategoryBySlug, getCategoryLinkIds } from "#db/categories.ts";
import { knownPart } from "#db/fill-together.ts";
import { getGroupsInOrder } from "#db/groups.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import { compact } from "#fp";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { defineRoutes, type TypedRouteHandler } from "#routes/router.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import { categoryPage } from "#templates/public/category-page.tsx";
import { startCatalog } from "./group-liveness.ts";
import { loadCatalogPageCards } from "./public-listing-cards.ts";
import { publicNavProps } from "./site-nav.ts";

const loadCategoryCandidates = async (categoryId: number) => {
  const { groupIds, listingIds } = await getCategoryLinkIds(categoryId);
  const [rows, candidates] = await Promise.all([
    getListingsWithCountsByIds(listingIds),
    getGroupsInOrder(groupIds),
  ]);
  return { candidates, listings: compact(rows).filter(isPublicListing) };
};

/** The API needs no menu, attributes or calendar for its category rows. */
export const publicCategoryReads = async (categoryId: number) => {
  const rows = await loadCategoryCandidates(categoryId);
  const { decision } = await startCatalog(rows, knownPart(null));
  return { listings: rows.listings, ...(await decision) };
};

export const handlePublicCategory: TypedRouteHandler<
  typeof PUBLIC_PAGES.category.get
> = (request, { slug }) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const category = await getCategoryBySlug(slug);
    if (category === null) return notFoundResponse();
    const [cards, nav] = await Promise.all([
      loadCatalogPageCards(
        request,
        loadCategoryCandidates(category.id),
        category.description,
        false,
      ),
      publicNavProps(null, { activeCategoryId: category.id }),
    ]);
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

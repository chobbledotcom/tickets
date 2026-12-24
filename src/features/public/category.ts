/**
 * GET /category/:slug - one public category page.
 */

import { getCategoryBySlug } from "#db/categories.ts";
import {
  categoryGroupsPart,
  categoryListingsPart,
} from "#db/category-catalog.ts";
import { knownPart, readPage } from "#db/fill-together.ts";
import { categoryGroupListingsPart, indexGroupMembers } from "#db/groups.ts";
import { settingsRead } from "#db/settings/read.ts";
import { byId, mapNotNullish } from "#fp";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { defineRoutes, type TypedRouteHandler } from "#routes/router.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import { categoryPage } from "#templates/public/category-page.tsx";
import type { ListingWithCount } from "#types";
import { loadCatalog, withMembers } from "./group-liveness.ts";
import { loadCatalogPageCards } from "./public-listing-cards.ts";

const loadCategoryCandidates = async (categoryId: number) => {
  const {
    groups: candidates,
    listings: direct,
    members: rows,
  } = await readPage({
    groups: categoryGroupsPart(categoryId),
    listings: categoryListingsPart(categoryId),
    members: categoryGroupListingsPart(categoryId),
  });
  const active = indexGroupMembers(
    candidates.map((categoryGroup) => categoryGroup.id),
    rows,
  );
  const groups = withMembers(candidates, active);
  const membersById = byId([...active.values()].flat());
  const listings = mapNotNullish(
    (listing: ListingWithCount) => membersById.get(listing.id) ?? listing,
  )(direct);
  return { groups, listings: listings.filter(isPublicListing) };
};

/** The API needs no menu, attributes or calendar for its category rows. */
export const publicCategoryReads = async (categoryId: number) => {
  const rows = await loadCategoryCandidates(categoryId);
  const { capacity, classification, groups } = await loadCatalog(
    rows,
    knownPart(null),
  );
  return { capacity, classification, groups, listings: rows.listings };
};

export const handlePublicCategory: TypedRouteHandler<
  typeof PUBLIC_PAGES.category.get
> = (request, { slug }) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const category = await getCategoryBySlug(slug);
    if (category === null) return notFoundResponse();
    const cards = await loadCatalogPageCards(
      request,
      loadCategoryCandidates(category.id),
      category.description,
      category.id,
    );
    return htmlResponse(
      categoryPage({
        ...cards,
        category,
        websiteTitle: settingsRead.websiteTitle,
      }),
    );
  });

export const categoryRoutes = defineRoutes({
  [PUBLIC_PAGES.category.get]: handlePublicCategory,
});

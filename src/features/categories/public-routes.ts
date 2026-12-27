/**
 * GET /category/:slug - one public category page.
 */

import { hmacHash } from "#crypto/hashing.ts";
import {
  combinePageParts,
  knownPart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { categoryGroupListingsPart, indexGroupMembers } from "#db/groups.ts";
import { settingsRead } from "#db/settings/read.ts";
import { loadCatalog } from "#features/public/group-liveness.ts";
import { withMembers } from "#features/public/group-members.ts";
import { loadCatalogPageCards } from "#features/public/public-listing-cards.ts";
import { htmlResponse, notFoundResponse } from "#features/response.ts";
import { defineRoutes, type TypedRouteHandler } from "#features/router.ts";
import { byId, mapNotNullish } from "#fp";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import type { ListingWithCount } from "#types";
import {
  type CategoryScope,
  categoryGroupsPart,
  categoryListingsPart,
} from "./catalog-db.ts";
import { categoryBySlugIndexPart } from "./db.ts";
import { categoryPage } from "./public-templates.tsx";

const categoryCandidatesPart = (scope: CategoryScope) =>
  combinePageParts(
    {
      groups: categoryGroupsPart(scope),
      listings: categoryListingsPart(scope),
      members: categoryGroupListingsPart(scope),
    },
    ({ groups: candidates, listings: direct, members: rows }) => {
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
    },
  );

const loadCategoryCandidates = (scope: CategoryScope) =>
  readPart(categoryCandidatesPart(scope));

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
    const slugIndex = await hmacHash(slug);
    const scope = { slugIndex };
    const { candidates, category } = await readPage({
      candidates: categoryCandidatesPart(scope),
      category: categoryBySlugIndexPart(slugIndex),
    });
    if (category === null) return notFoundResponse();
    const cards = await loadCatalogPageCards(
      request,
      candidates,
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

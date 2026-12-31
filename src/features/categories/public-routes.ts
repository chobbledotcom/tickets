/**
 * GET /category/:slug - one public category page.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { settingsRead } from "#db/settings/read.ts";
import { htmlResponse, notFoundResponse } from "#features/http/response.ts";
import { defineRoutes, type TypedRouteHandler } from "#features/http/router.ts";
import { loadCatalogPageCards } from "#features/public/public-listing-cards.ts";
import { PUBLIC_PAGES } from "#shared/public/pages.ts";
import { requirePublicSite } from "#shared/public/site.ts";
import { categoryPage } from "./public-templates.tsx";

export const handlePublicCategory: TypedRouteHandler<
  typeof PUBLIC_PAGES.category.get
> = (request, { slug }) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const slugIndex = await hmacHash(slug);
    const loaded = await loadCatalogPageCards(request, {
      category: { slug, slugIndex },
    });
    if (loaded === null) return notFoundResponse();
    return htmlResponse(
      categoryPage({
        ...loaded,
        websiteTitle: settingsRead.websiteTitle,
      }),
    );
  });

export const categoryRoutes = defineRoutes({
  [PUBLIC_PAGES.category.get]: handlePublicCategory,
});

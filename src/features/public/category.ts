/**
 * GET /category/:slug - one public category page.
 */

import {
  getAllCategories,
  getCategoryBySlug,
  getCategoryListingRows,
} from "#db/categories.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import { compact } from "#fp";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { defineRoutes, type TypedRouteHandler } from "#routes/router.ts";
import { categoryChildren } from "#shared/category-tree.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import { categoryPage } from "#templates/public/category-page.tsx";
import { childCardState } from "#templates/public/homepage.tsx";
import { classifyForDiscovery } from "./discovery.ts";
import { buildPublicListingCards } from "./public-listing-cards.ts";
import { publicNavProps } from "./site-nav.ts";

export const handlePublicCategory: TypedRouteHandler<"GET /category/:slug"> = (
  _request,
  { slug },
) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const category = await getCategoryBySlug(slug);
    if (category === null) return notFoundResponse();
    const [allCategories, linksByCategory, nav] = await Promise.all([
      getAllCategories(),
      getCategoryListingRows([category.id]),
      publicNavProps(null),
    ]);
    const links = linksByCategory.get(category.id) ?? [];
    const rows = compact(
      await getListingsWithCountsByIds(links.map((link) => link.listingId)),
    ).filter(isPublicListing);
    const classification = await classifyForDiscovery(rows);
    const { attributesByListing, listings } = await buildPublicListingCards(
      rows,
      classification,
    );
    await addPageImageUrls([
      category.description,
      ...rows.map((listing) => listing.description),
      settingsRead.siteFooter,
    ]);
    return htmlResponse(
      categoryPage({
        attributesByListing,
        category,
        childCategories: categoryChildren(allCategories, category.id),
        childStateOf: childCardState(
          classification.nonStandaloneChildIds,
          classification.addOnChildIds,
        ),
        galleryView: settingsRead.listingMode === "image",
        listings,
        nav,
        websiteTitle: settingsRead.websiteTitle,
      }),
    );
  });

export const categoryRoutes = defineRoutes({
  "GET /category/:slug": handlePublicCategory,
});

/**
 * GET /category/:slug - one public category page.
 */

import {
  getAllCategories,
  getCategoryBySlug,
  getCategoryListingIds,
} from "#db/categories.ts";
import { getActiveHolidays } from "#db/holidays.ts";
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
import { childCardState } from "#templates/public/listing-cards.tsx";
import type { ListingWithCount } from "#types";
import { classifyForDiscovery } from "./discovery.ts";
import {
  buildPublicListingCards,
  loadPublicDateFilter,
} from "./public-listing-cards.ts";
import { publicNavProps } from "./site-nav.ts";

/** Active, non-hidden listings of one category, in the category's stored order. */
export const loadPublicCategoryListings = async (
  categoryId: number,
): Promise<ListingWithCount[]> =>
  compact(
    await getListingsWithCountsByIds(await getCategoryListingIds(categoryId)),
  ).filter(isPublicListing);

export const handlePublicCategory: TypedRouteHandler<"GET /category/:slug"> = (
  request,
  { slug },
) =>
  requirePublicSite(async () => {
    if (!settingsRead.features.categories) return notFoundResponse();
    const category = await getCategoryBySlug(slug);
    if (category === null) return notFoundResponse();
    const [allCategories, rows, nav] = await Promise.all([
      getAllCategories(),
      loadPublicCategoryListings(category.id),
      publicNavProps(null, category.id),
    ]);
    const [classification, { dateFilter, requestedDate }] = await Promise.all([
      classifyForDiscovery(rows),
      loadPublicDateFilter(request, rows, getActiveHolidays),
    ]);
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
        dateFilter,
        galleryView: settingsRead.listingMode === "image",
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

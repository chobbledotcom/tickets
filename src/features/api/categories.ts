/**
 * Public JSON API routes for categories — browsing the category tree and
 * reading one category with its child categories and bookable listings.
 */

import {
  getAllCategories,
  getCategoryBySlug,
  getCategoryListingIds,
} from "#db/categories.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import { compact, mapById, requiredMapValue } from "#fp";
import { apiError, apiResponse } from "#routes/api/cors.ts";
import { withSlugLoaded } from "#routes/api/helpers.ts";
import {
  type PublicListing,
  toPublicDiscoveryListings,
} from "#routes/api/public-listing.ts";
import { categoryChildren, categoryTree } from "#shared/category-tree.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import type { Category } from "#types";

const CATEGORY_NOT_FOUND = "Category not found";
const CATEGORIES_NOT_FOUND = "Categories not found";

/** The plain fields every public category representation shares. */
export type PublicCategoryBase = {
  description: string;
  name: string;
  slug: string;
  url: string;
};

/** One category in the tree list: its base fields, its parent's slug (or null
 *  at the top level), and its nesting depth.
 *
 *  @unread-fields external-output: apiResponse serialises the complete public category. */
export type PublicCategorySummary = PublicCategoryBase & {
  depth: number;
  parentSlug: string | null;
};

/** One category in detail: its base fields, its parent's slug, its direct
 *  child categories in display order, and its public listings in display order.
 *
 *  @unread-fields external-output: apiResponse serialises the complete public category detail. */
export type PublicCategoryDetail = PublicCategoryBase & {
  children: PublicCategoryBase[];
  listings: PublicListing[];
  parentSlug: string | null;
};

const categoryBase = (category: Category): PublicCategoryBase => ({
  description: category.description,
  name: category.name,
  slug: category.slug,
  url: `/category/${category.slug}`,
});

const parentSlugOf = (
  slugById: ReadonlyMap<number, string>,
  parentCategoryId: number | null,
): string | null =>
  parentCategoryId === null
    ? null
    : requiredMapValue(slugById, parentCategoryId);

const loadPublicCategoryOr404 = async (
  slug: string,
): Promise<Category | Response> => {
  if (!settingsRead.features.categories) {
    return apiError(CATEGORY_NOT_FOUND, 404);
  }
  const category = await getCategoryBySlug(slug);
  return category === null ? apiError(CATEGORY_NOT_FOUND, 404) : category;
};

const withPublicCategory = withSlugLoaded<Category>(loadPublicCategoryOr404);

/** GET /api/categories — list all categories in tree order. */
export const handleListCategories = async (): Promise<Response> => {
  if (!settingsRead.features.categories) {
    return apiError(CATEGORIES_NOT_FOUND, 404);
  }
  const all = await getAllCategories();
  const slugById = mapById((entry: Category) => entry.slug)(all);
  const categories: PublicCategorySummary[] = categoryTree(all).map(
    ({ category, depth }) => ({
      ...categoryBase(category),
      depth,
      parentSlug: parentSlugOf(slugById, category.parentCategoryId),
    }),
  );
  return apiResponse({ categories });
};

/** GET /api/categories/:slug — single category detail with child categories
 *  and public listings in stored order. */
export const handleGetCategory = withPublicCategory(
  async (_request, category) => {
    const [allCategories, listingIds] = await Promise.all([
      getAllCategories(),
      getCategoryListingIds(category.id),
    ]);
    const visibleListings = compact(
      await getListingsWithCountsByIds(listingIds),
    ).filter(isPublicListing);
    const listings = await toPublicDiscoveryListings(visibleListings);
    const slugById = mapById((entry: Category) => entry.slug)(allCategories);
    const detail: PublicCategoryDetail = {
      ...categoryBase(category),
      children: categoryChildren(allCategories, category.id).map(categoryBase),
      listings,
      parentSlug: parentSlugOf(slugById, category.parentCategoryId),
    };
    return apiResponse({ category: detail });
  },
);

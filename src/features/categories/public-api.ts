/**
 * Public JSON API routes for categories — browsing the category tree and
 * reading one category with its child categories and bookable listings.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { settingsRead } from "#db/settings/read.ts";
import { apiError, apiResponse } from "#features/api/cors.ts";
import {
  type PublicListing,
  toPublicDiscoveryListings,
} from "#features/api/public-listing.ts";
import { loadCatalogFromScope } from "#features/public/group-liveness.ts";
import { publicGroupListItem } from "#features/public/group-members.ts";
import { mapById, requiredMapValue } from "#fp";
import type { Category } from "#types";
import { allCategoriesPart, getAllCategories } from "./db.ts";
import { categoryChildren, categoryTree } from "./tree.ts";

const CATEGORY_NOT_FOUND = "Category not found";
const CATEGORIES_NOT_FOUND = "Categories not found";

/** The plain fields every public category representation shares. */
type PublicCategoryBase = {
  description: string;
  name: string;
  slug: string;
  url: string;
};

/** One category in the tree list: its base fields, its parent's slug (or null
 *  at the top level), and its nesting depth.
 *
 *  @unread-fields external-output: apiResponse serialises the public category. */
export type PublicCategorySummary = PublicCategoryBase & {
  depth: number;
  parentSlug: string | null;
};

/** One category in detail: its base fields, its parent's slug, its direct
 *  child categories in display order, and its public listings and groups.
 *
 *  @unread-fields external-output: apiResponse serialises the category detail. */
export type PublicCategoryDetail = PublicCategoryBase & {
  children: PublicCategoryBase[];
  groups: PublicCategoryBase[];
  listings: PublicListing[];
  parentSlug: string | null;
};

const categoryBase = (category: Category): PublicCategoryBase => ({
  description: category.description,
  name: category.name,
  slug: category.slug,
  url: `/category/${category.slug}`,
});

const slugsById = mapById((entry: Category) => entry.slug);

const parentSlugOf = (
  slugById: ReadonlyMap<number, string>,
  parentCategoryId: number | null,
): string | null =>
  parentCategoryId === null
    ? null
    : requiredMapValue(slugById, parentCategoryId);

const withCategories =
  <Args extends readonly unknown[]>(
    missing: string,
    run: (...args: Args) => Promise<Response>,
  ) =>
  (...args: Args): Promise<Response> =>
    settingsRead.features.categories
      ? run(...args)
      : Promise.resolve(apiError(missing, 404));

/** GET /api/categories — list all categories in tree order. */
export const handleListCategories = withCategories(
  CATEGORIES_NOT_FOUND,
  async () => {
    const all = await getAllCategories();
    const slugById = slugsById(all);
    const categories: PublicCategorySummary[] = categoryTree(all).map(
      ({ category, depth }) => ({
        ...categoryBase(category),
        depth,
        parentSlug: parentSlugOf(slugById, category.parentCategoryId),
      }),
    );
    return apiResponse({ categories });
  },
);

/** GET /api/categories/:slug — single category detail with child categories
 *  and public listings in stored order. */
export const handleGetCategory = withCategories(
  CATEGORY_NOT_FOUND,
  async (_request: Request, { slug }: { slug: string }) => {
    const slugIndex = await hmacHash(slug);
    const catalog = await loadCatalogFromScope(
      { category: { slugIndex } },
      allCategoriesPart,
    );
    if (catalog === null) return apiError(CATEGORY_NOT_FOUND, 404);
    const { category, details: allCategories } = catalog;
    const listings = toPublicDiscoveryListings(catalog);
    const detail: PublicCategoryDetail = {
      ...categoryBase(category),
      children: categoryChildren(allCategories, category.id).map(categoryBase),
      groups: catalog.groups.map(publicGroupListItem),
      listings,
      parentSlug: parentSlugOf(
        slugsById(allCategories),
        category.parentCategoryId,
      ),
    };
    return apiResponse({ category: detail });
  },
);

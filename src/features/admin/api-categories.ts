/**
 * Admin JSON API routes for categories — accessible via API key or
 * cookie+CSRF. The audience, feature gate, and transactional writes come from
 * the category record. The field reads come from CATEGORY_FIELDS.
 */

import {
  getCategoryListingIdsByCategories,
  isCategorySlugTaken,
} from "#db/categories.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { generateUniqueEntitySlug } from "#db/slug-registry.ts";
import { mapById, requiredMapValue } from "#fp";
import { categoryRecord } from "#shared/records/categories.ts";
import type {
  CreateCategoryBody,
  UpdateCategoryBody,
} from "#shared/records/category-body.ts";
import {
  CATEGORY_FIELDS,
  type CategoryInput,
} from "#shared/records/category-fields.ts";
import { sluggedBodyMappers } from "#shared/rest/field-reads.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { okResult, type Result } from "#shared/result.ts";
import type { Category } from "#types";

export const categoryApiRoutes = recordApi(categoryRecord, {
  hydrate: async (rows) => {
    const listingIdsByCategory = await runWithPrimaryReads(() =>
      getCategoryListingIdsByCategories(rows.map((row) => row.id)),
    );
    return mapById((row: Category) => ({
      listing_ids: requiredMapValue(listingIdsByCategory, row.id),
    }))(rows);
  },
  ...sluggedBodyMappers(
    CATEGORY_FIELDS,
    () => generateUniqueEntitySlug(isCategorySlugTaken),
    (
      values,
      body: CreateCategoryBody | UpdateCategoryBody,
      existing: Category | null,
    ): Result<CategoryInput> =>
      okResult({
        ...values,
        ...(body.listing_ids === undefined
          ? {}
          : { listingIds: body.listing_ids }),
        parentCategoryId:
          body.parent_category_id !== undefined
            ? body.parent_category_id
            : (existing?.parentCategoryId ?? null),
      }),
  ),
  stripKeys: ["slug_index", "sort_order"],
});

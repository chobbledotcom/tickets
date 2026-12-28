/**
 * Admin JSON API routes for categories — accessible via API key or
 * cookie+CSRF. The audience, feature gate, and transactional writes come from
 * the category record. The field reads come from CATEGORY_FIELDS.
 */

import { generateUniqueEntitySlug } from "#db/slug-registry.ts";
import { mapById } from "#fp";
import { snakeCaseKeys } from "#shared/column-names.ts";
import { sluggedBodyMappers } from "#shared/rest/field-reads.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { okResult, type Result } from "#shared/result.ts";
import type { Category } from "#types";
import type { CreateCategoryBody, UpdateCategoryBody } from "./body.ts";
import { categoryLinksByCategoriesPart, isCategorySlugTaken } from "./db.ts";
import { CATEGORY_FIELDS, type CategoryInput } from "./fields.ts";
import { categoryRecord } from "./record.ts";

export const categoryApiRoutes = recordApi(categoryRecord, {
  hydrate: {
    extras: (rows, { groupsOf, listingsOf }) =>
      mapById((row: Category) =>
        snakeCaseKeys({
          groupIds: groupsOf(row.id),
          listingIds: listingsOf(row.id),
        }),
      )(rows),
    part: categoryLinksByCategoriesPart,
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
        groupIds: body.group_ids,
        listingIds: body.listing_ids,
        parentCategoryId:
          body.parent_category_id === undefined
            ? (existing?.parentCategoryId ?? null)
            : body.parent_category_id,
      }),
  ),
  stripKeys: ["slug_index", "sort_order"],
});

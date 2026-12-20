/**
 * The category record: its table, its transactional writes, its delete guard,
 * and its admin surface.
 */

import {
  type CategoryFailure,
  categoryWrites,
  deleteCategory,
  getAdminCategories,
} from "#db/categories.ts";
import { records } from "#db/record-table.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  CATEGORY_FIELDS,
  type CategoryInput,
} from "#shared/records/category-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  conflictOn,
  type RefusalWords,
  ruleFromValidator,
  sharedResultWrites,
} from "#shared/rest/record-command.ts";
import { validateSlug } from "#shared/slug.ts";
import type { Category } from "#types";

/* jscpd:ignore-start -- static data, not code */
const CATEGORY_ERROR_KEYS: Record<CategoryFailure, string> = {
  groups_bad_choice: "categories.groups_bad_choice",
  has_children: "error.category_has_children",
  listings_bad_choice: "categories.listings_bad_choice",
  notFound: "error.category_parent_missing",
  parent_cycle: "error.category_parent_cycle",
  parent_missing: "error.category_parent_missing",
  slug_taken: "error.slug_in_use_category",
};
/* jscpd:ignore-end */

const categoryRefusals = {
  message: (error: CategoryFailure) => t(CATEGORY_ERROR_KEYS[error]),
  notFound: "notFound",
  status: conflictOn<CategoryFailure>("slug_taken", "has_children"),
} as const satisfies RefusalWords<CategoryFailure>;

/** A category keeps its own slug on an edit, so the check excludes its id. */
export const categoryRecord = defineNamedRowRecord<
  RecordShapeOf<Category, CategoryInput, Category>
>()({
  activityName: "Category",
  api: ADMIN_API_RESOURCES.categories,
  fields: CATEGORY_FIELDS,
  getAll: getAdminCategories,
  load: records.categories.findPrimary,
  nameLabel: "categories.name_label",
  rule: ruleFromValidator<CategoryInput, Category>((input) =>
    Promise.resolve(validateSlug(input.slug)),
  ),
  saveLanding: "category",
  surface: "categories",
  write: sharedResultWrites(categoryRefusals)(categoryWrites, deleteCategory),
});

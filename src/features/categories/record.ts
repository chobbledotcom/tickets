/**
 * The category record: its table, its transactional writes, its delete guard,
 * and its admin surface.
 */

import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  type RefusalWords,
  ruleFromValidator,
  sharedResultWrites,
} from "#shared/rest/record-command.ts";
import { validateSlug } from "#shared/slug.ts";
import type { Category } from "#types";
import {
  adminCategoriesPart,
  type CategoryFailure,
  categoryWrites,
  deleteCategory,
  getAdminCategories,
} from "./db.ts";
import { CATEGORY_FIELDS, type CategoryInput } from "./fields.ts";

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
} as const satisfies RefusalWords<CategoryFailure>;

/** A category keeps its own slug on an edit, so the check excludes its id. */
export const categoryRecord = defineNamedRowRecord<
  RecordShapeOf<Category, CategoryInput, Category>
>()({
  activityName: "Category",
  allPart: adminCategoriesPart,
  api: ADMIN_API_RESOURCES.categories,
  fields: CATEGORY_FIELDS,
  getAll: getAdminCategories,
  load: records.categories.findPrimary,
  nameLabel: "categories.name_label",
  onePart: records.categories.onePrimaryPart,
  rule: ruleFromValidator<CategoryInput, Category>((input) =>
    Promise.resolve(validateSlug(input.slug)),
  ),
  saveLanding: "category",
  surface: "categories",
  table: tables.categories,
  write: sharedResultWrites(categoryRefusals)(categoryWrites, deleteCategory),
});

/**
 * The category record: its table, its transactional writes, its delete guard,
 * and its admin surface.
 */

import {
  type CategoryFailure,
  categories,
  categoryWrites,
  deleteCategory,
  getCategoryById,
} from "#db/categories.ts";
import { t } from "#i18n";
import {
  CATEGORY_FIELDS,
  type CategoryInput,
} from "#shared/records/category-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  type RefusalWords,
  sharedResultWrites,
} from "#shared/rest/record-command.ts";
import type { Category } from "#types";

/* jscpd:ignore-start -- static data, not code */
const CATEGORY_ERROR_KEYS: Record<CategoryFailure, string> = {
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
  fields: CATEGORY_FIELDS,
  getAll: () => categories.getAll(),
  load: getCategoryById,
  nameLabel: "categories.name_label",
  saveLanding: "category",
  surface: "categories",
  write: sharedResultWrites(categoryRefusals)(categoryWrites, deleteCategory),
});

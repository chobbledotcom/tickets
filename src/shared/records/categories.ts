/**
 * The category record: its table, its one write rule, its delete guard, and
 * its admin surface.
 */

import {
  categories,
  categoryHasChildren,
  categoryParentLinks,
  deleteCategory,
  getCategoryById,
  isCategorySlugTaken,
  wouldCycle,
} from "#db/categories.ts";
import type { TxScope } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { refuseTheWriteOn } from "#db/transaction.ts";
import { t } from "#i18n";
import {
  CATEGORY_FIELDS,
  type CategoryInput,
} from "#shared/records/category-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { ruleFromValidator } from "#shared/rest/record-command.ts";
import type { Category } from "#types";

/** Shared shape of the category validators: an error message, or null when
 *  valid. `id` is the category being edited (absent on create). */
export type CategoryValidator = (
  input: CategoryInput,
  id?: number,
) => Promise<string | null>;

/** The cycle refusal for this parent, or null when the move is safe. */
const cycleErrorOrNull = (
  links: ReadonlyMap<number, number | null>,
  id: number,
  parentId: number,
): string | null =>
  wouldCycle(links, { id, parentId }) ? t("error.category_parent_cycle") : null;

/** Run `work` with the input's parent id, or answer `top` at the top level. */
const withParentId = async <Value>(
  input: CategoryInput,
  top: Value,
  work: (parentId: number) => Promise<Value>,
): Promise<Value> => {
  const parentId = input.parentCategoryId;
  return parentId === null ? top : work(parentId);
};

/** The parent error from already-loaded links. */
const parentErrorFromLinks = (
  links: ReadonlyMap<number, number | null>,
  id: number,
  input: CategoryInput,
): Promise<string | null> =>
  withParentId(input, null, async (parentId) =>
    links.has(parentId)
      ? cycleErrorOrNull(links, id, parentId)
      : t("error.category_parent_missing"),
  );

/** Why a category cannot take this parent, or null when it can. */
const parentErrorOrNull = async (
  input: CategoryInput,
  id?: number,
): Promise<string | null> => {
  const parentId = input.parentCategoryId;
  if (parentId === null) return null;
  if (!(await getCategoryById(parentId))) {
    return t("error.category_parent_missing");
  }
  if (id === undefined) return null;
  return cycleErrorOrNull(await categoryParentLinks(), id, parentId);
};

const validateCategory: CategoryValidator = async (input, id) => {
  if (input.sortOrder < 0) return t("error.category_order_invalid");
  if (await isCategorySlugTaken(input.slug, id)) {
    return t("error.slug_in_use_category");
  }
  return parentErrorOrNull(input, id);
};

/** Re-check the parent inside the write transaction, so two edits cannot form
 *  a cycle between their pre-write reads and their commits. */
const checkCategoryParentTx = async (
  tx: TxScope,
  id: number,
  input: CategoryInput,
): Promise<string | null> =>
  parentErrorFromLinks(await categoryParentLinks(tx), id, input);

/** A category keeps its own slug on an edit, so the check excludes its id. */
export const categoryRecord = defineNamedRowRecord<
  RecordShapeOf<Category, CategoryInput, Category>
>()({
  activityName: "Category",
  // The row can write the parent column, so the parent check must run inside
  // the same transaction. A deleted parent or a cycle rolls the row back.
  afterWrite: async (tx, id, input) => {
    refuseTheWriteOn(await checkCategoryParentTx(tx, id, input));
  },
  deleteRefusal: async (id) =>
    (await categoryHasChildren(id)) ? t("error.category_has_children") : null,
  fields: CATEGORY_FIELDS,
  getAll: () => categories.getAll(),
  load: getCategoryById,
  nameLabel: "categories.name_label",
  onDelete: (id) => deleteCategory(id),
  rule: ruleFromValidator<CategoryInput, Category>(validateCategory),
  saveLanding: "category",
  surface: "categories",
  table: tables.categories,
});

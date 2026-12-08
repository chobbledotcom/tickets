/**
 * Admin category management routes. The category record owns its transactional
 * writes and delete guard. Parent and listing links sit outside the shared
 * field list.
 */

import {
  categoryHasChildren,
  getAllCategories,
  getCategoryListingCounts,
  getCategoryListingIds,
  isCategorySlugTaken,
} from "#db/categories.ts";
import { getAllListings } from "#db/listings/records.ts";
import { generateUniqueEntitySlug } from "#db/slug-registry.ts";
import { t } from "#i18n";
import {
  editErrorRenderer,
  type RejectedEdit,
} from "#routes/admin/entity-write-tab.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { categoryDescendantIds, categoryTree } from "#shared/category-tree.ts";
import type { FormParams } from "#shared/form-data.ts";
import { categoryRecord } from "#shared/records/categories.ts";
import {
  CATEGORY_FIELDS,
  type CategoryInput,
} from "#shared/records/category-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import { formFieldsInput, shownFieldKeys } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { normalizeSlug } from "#shared/slug.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  CategoryEditPanel,
  type CategoryParentOption,
  categoryDeletePage,
  categoryListPage,
  categoryNewPage,
} from "#templates/admin/categories.tsx";
import {
  type CategoryCreateFormValues,
  type CategoryFormValues,
  getCategoryCreateForm,
  getCategoryForm,
} from "#templates/fields/category.ts";
import type { Category } from "#types";
import { recordEditPage } from "./record-edit-page.ts";

/** The legal parents for a category: every category except itself and its
 *  descendants, in tree order. */
const parentOptionsFor = (
  all: readonly Category[],
  excludeId?: number,
): CategoryParentOption[] => {
  const blocked =
    excludeId === undefined
      ? new Set<number>()
      : new Set([excludeId, ...categoryDescendantIds(all, excludeId)]);
  return categoryTree(all)
    .filter(({ category }) => !blocked.has(category.id))
    .map(({ category, depth }) => ({
      depth,
      id: category.id,
      name: category.name,
    }));
};

/** Read the submitted parent. Blank means the top level. */
const parentIdOf = (form: FormParams): number | null => {
  const raw = form.getString("parentCategoryId");
  return raw === ""
    ? null
    : requireValue(
        parsePositiveInt(raw),
        "The category parent box holds no category id",
      );
};

/** Check the page controls outside the shared form schema. */
const validateExtraFields = (form: FormParams): string | null => {
  const parent = form.getString("parentCategoryId");
  if (parent !== "" && parsePositiveInt(parent) === null) {
    return t("error.category_parent_missing");
  }
  return form.getPositiveIdArray("listingIds").ok
    ? null
    : t("categories.listings_bad_choice");
};

const shownCategoryFields = (): ReadonlySet<string> =>
  shownFieldKeys(CATEGORY_FIELDS, getCategoryCreateForm().fields, []);

/** One category write input from a form and its generated or submitted slug. */
const categoryInput = (
  values: CategoryCreateFormValues,
  form: FormParams,
  slug: string,
  listingIds?: readonly number[],
): CategoryInput => ({
  ...formFieldsInput(CATEGORY_FIELDS, values, shownCategoryFields()),
  ...(listingIds === undefined ? {} : { listingIds }),
  parentCategoryId: parentIdOf(form),
  slug,
});

const toCreateInput = async (
  values: CategoryCreateFormValues,
  form: FormParams,
): Promise<CategoryInput> => {
  const { slug } = await generateUniqueEntitySlug(isCategorySlugTaken);
  return categoryInput(values, form, slug);
};

const toEditInput = (
  values: CategoryFormValues,
  form: FormParams,
): CategoryInput =>
  categoryInput(
    values,
    form,
    normalizeSlug(values.slug),
    form.getNumberArray("listingIds"),
  );

/** The Edit tab's panel, with the parents the loaded categories allow and the
 *  listings the category can link. */
const loadEditPanel = async (
  category: Category,
  rejected?: RejectedEdit,
): Promise<JSX.Element> => {
  const [all, allListings, listingIds] = await Promise.all([
    getAllCategories(),
    getAllListings(),
    getCategoryListingIds(category.id),
  ]);
  const storedParent =
    category.parentCategoryId === null ? "" : String(category.parentCategoryId);
  return CategoryEditPanel({
    category,
    ...(rejected === undefined ? {} : { error: rejected.error }),
    listings: allListings,
    parentOptions: parentOptionsFor(all, category.id),
    selectedListingIds:
      rejected === undefined
        ? new Set(listingIds)
        : new Set(rejected.form.getNumberArray("listingIds")),
    selectedParentValue:
      rejected === undefined
        ? storedParent
        : rejected.form.getString("parentCategoryId"),
    ...(rejected === undefined
      ? {}
      : { values: rejected.form.toRenderValues() }),
  });
};

export const categoryPage = recordEditPage(categoryRecord, {
  edit: (category, _ctx, rejected) => loadEditPanel(category, rejected),
});

const pages = recordPages(categoryRecord, {
  deleteGuard: async (category) =>
    (await categoryHasChildren(category.id))
      ? t("error.category_has_children")
      : null,
  deleteGuardInTx: true,
  editForm: getCategoryForm(),
  form: getCategoryCreateForm(),
  renderDelete: categoryDeletePage,
  renderEditError: editErrorRenderer(
    () => categoryPage,
    "edit",
    (category, _ctx, rejected) => loadEditPanel(category, rejected),
  ),
  renderList: async (rows, session, success) =>
    categoryListPage(await getCategoryListingCounts())(
      rows,
      session,
      success,
      undefined,
    ),
  renderNew: async (session, error) => {
    const all = await getAllCategories();
    return categoryNewPage({
      ...(error === undefined ? {} : { error }),
      parentOptions: parentOptionsFor(all),
      session,
    });
  },
  toEditInput,
  toInput: toCreateInput,
  validateForm: validateExtraFields,
});

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(categoryRecord, pages, categoryPage),
});

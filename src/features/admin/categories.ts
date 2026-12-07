/**
 * Admin category management routes. The category record owns the write rule
 * and the delete guard. Parent and order are page controls outside the shared
 * field list.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { getAllCategories, isCategorySlugTaken } from "#db/categories.ts";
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
import type { CategoryInput } from "#shared/records/category-fields.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { normalizeSlug } from "#shared/slug.ts";
import { parsePositiveInt, parseSignedInt } from "#shared/validation/number.ts";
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
  if (raw === "") return null;
  const id = parsePositiveInt(raw);
  if (id === null) {
    throw new Error("The category parent box holds no category id");
  }
  return id;
};

/** Read the submitted order. The form check refused a blank or negative box. */
const sortOrderOf = (form: FormParams): number => {
  const order = parseSignedInt(form.getString("sortOrder"));
  if (order === null || order < 0) {
    throw new Error("The category order box holds no whole number");
  }
  return order;
};

/** Check the page controls before the record's own rule runs. */
const validateExtraFields = (form: FormParams): string | null => {
  const parent = form.getString("parentCategoryId");
  if (parent !== "" && parsePositiveInt(parent) === null) {
    return t("error.category_parent_missing");
  }
  const order = parseSignedInt(form.getString("sortOrder"));
  return order === null || order < 0 ? t("error.category_order_invalid") : null;
};

/** One category write input from a form and its generated or submitted slug. */
const categoryInput = (
  values: Pick<CategoryInput, "description" | "name">,
  form: FormParams,
  slug: string,
  slugIndex: CategoryInput["slugIndex"],
): CategoryInput => ({
  description: values.description,
  name: values.name,
  parentCategoryId: parentIdOf(form),
  slug,
  slugIndex,
  sortOrder: sortOrderOf(form),
});

const toCreateInput = async (
  values: CategoryCreateFormValues,
  form: FormParams,
): Promise<CategoryInput> => {
  const { slug, slugIndex } =
    await generateUniqueEntitySlug(isCategorySlugTaken);
  return categoryInput(values, form, slug, slugIndex);
};

const toEditInput = async (
  values: CategoryFormValues,
  form: FormParams,
): Promise<CategoryInput> => {
  const slug = normalizeSlug(values.slug);
  return categoryInput(values, form, slug, await hmacHash(slug));
};

/** The Edit tab's panel, with the parents the loaded categories allow. */
const loadEditPanel = async (
  category: Category,
  rejected?: RejectedEdit,
): Promise<JSX.Element> => {
  const all = await getAllCategories();
  return CategoryEditPanel({
    category,
    ...(rejected === undefined ? {} : { error: rejected.error }),
    parentOptions: parentOptionsFor(all, category.id),
    ...(rejected === undefined
      ? {}
      : { values: rejected.form.toRenderValues() }),
  });
};

export const categoryPage = recordEditPage(categoryRecord, {
  edit: (category, _ctx, rejected) => loadEditPanel(category, rejected),
});

const pages = recordPages(categoryRecord, {
  editForm: getCategoryForm(),
  form: getCategoryCreateForm(),
  renderDelete: categoryDeletePage,
  renderEditError: editErrorRenderer(
    () => categoryPage,
    "edit",
    (category, _ctx, rejected) => loadEditPanel(category, rejected),
  ),
  renderList: async (rows, session, success) => {
    const all = await getAllCategories();
    return categoryListPage(all)(rows, session, success, undefined);
  },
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

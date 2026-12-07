/** Category admin pages: the list, the create form, the edit panel, and the
 *  delete page. Parent and order are page controls outside the shared form. */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormRenderValuesFor } from "#shared/forms/definition.ts";
import { categoryRecord } from "#shared/records/categories.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  catalogParagraph,
  defineRecordPages,
  deleteLinkColumn,
  editNameColumn,
} from "#templates/admin/resource-pages.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import {
  getCategoryCreateForm,
  getCategoryForm,
} from "#templates/fields/category.ts";
import type { AdminSession, Category } from "#types";

/** One parent option the page offers, already filtered to legal parents. */
export type CategoryParentOption = {
  depth: number;
  id: number;
  name: string;
};

const indent = (depth: number): string => "— ".repeat(depth);

/** The parent and order controls shared by the create and edit pages. */
const CategoryExtraFields = ({
  parentOptions,
  selectedParentId,
  sortOrder,
}: {
  parentOptions: readonly CategoryParentOption[];
  selectedParentId: number | null;
  sortOrder: number;
}): JSX.Element => (
  <>
    <label for="category-parent">{t("categories.form.parent")}</label>
    <select id="category-parent" name="parentCategoryId">
      <option selected={selectedParentId === null} value="">
        {t("categories.form.parent_none")}
      </option>
      {parentOptions.map((option) => (
        <option
          selected={option.id === selectedParentId}
          value={String(option.id)}
        >
          {indent(option.depth)}
          {option.name}
        </option>
      ))}
    </select>
    <label for="category-order">{t("categories.form.order")}</label>
    <input
      id="category-order"
      min="0"
      name="sortOrder"
      required
      type="number"
      value={String(sortOrder)}
    />
    <p>
      <small>{t("categories.form.order_hint")}</small>
    </p>
  </>
);

/** The create page's field body. */
export const CategoryCreateFields = ({
  parentOptions,
}: {
  parentOptions: readonly CategoryParentOption[];
}): JSX.Element => (
  <>
    <Raw html={getCategoryCreateForm().render()} />
    <CategoryExtraFields
      parentOptions={parentOptions}
      selectedParentId={null}
      sortOrder={0}
    />
  </>
);

/** The entity page's Edit tab. */
export const CategoryEditPanel = ({
  category,
  error,
  parentOptions,
  values,
}: {
  category: Category;
  error?: string;
  parentOptions: readonly CategoryParentOption[];
  values?: FormRenderValuesFor<ReturnType<typeof getCategoryForm>["fields"]>;
}): JSX.Element =>
  recordEditPanel("categoryEdit", t("common.save_changes"))(
    category.id,
    error,
    <>
      <Raw
        html={getCategoryForm().render(
          values ?? {
            description: category.description,
            name: category.name,
            slug: category.slug,
          },
        )}
      />
      <CategoryExtraFields
        parentOptions={parentOptions}
        selectedParentId={category.parentCategoryId}
        sortOrder={category.sortOrder}
      />
    </>,
  );

/** The list columns. Parent names come from the loaded category set. */
const categoryColumns = (
  categories: readonly Category[],
): TableColumn<Category>[] => {
  const names = new Map(
    categories.map((category) => [category.id, category.name]),
  );
  return [
    editNameColumn<"category", Category>("category"),
    translatedTableColumn<Category>("categories.list.parent", (category) =>
      category.parentCategoryId === null
        ? ""
        : (names.get(category.parentCategoryId) ?? ""),
    ),
    translatedTableColumn<Category>("categories.form.order", (category) =>
      String(category.sortOrder),
    ),
    deleteLinkColumn((category) =>
      adminPath("categoryDelete", { id: category.id }),
    ),
  ];
};

/** The list page, built from the loaded rows because the parent column reads
 *  their names. */
export const categoryListPage = (categories: readonly Category[]) =>
  defineRecordPages(categoryRecord, {
    list: {
      add: "categories.add.heading",
      columns: categoryColumns(categories),
      empty: catalogParagraph("categories.no_categories"),
    },
  }).listPage;

/** The create page, with the parent options the loaded category set gives. */
export const categoryNewPage = ({
  error,
  parentOptions,
  session,
}: {
  error?: string;
  parentOptions: readonly CategoryParentOption[];
  session: AdminSession;
}): string =>
  renderAdminPageSpec({
    body: (
      <SaveForm
        action={adminPath("categories", {})}
        submitIcon="plus"
        submitLabel={t("categories.add.submit")}
      >
        <h1>{t("categories.add.heading")}</h1>
        <CategoryCreateFields parentOptions={parentOptions} />
      </SaveForm>
    ),
    flash: { error },
    route: "categoryNew",
    session,
    title: t("categories.add.title"),
  });

export const categoryDeletePage = recordDeletePage<Category>("categoryDelete", {
  name: recordName,
});

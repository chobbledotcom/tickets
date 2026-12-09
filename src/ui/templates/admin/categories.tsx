/** Category admin pages: the list, the create form, the edit panel, and the
 *  delete page. The parent select sits outside the shared form. */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { categoryChildren, categoryLabel } from "#shared/category-tree.ts";
import type { FormRenderValuesFor } from "#shared/forms/definition.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { categoryRecord } from "#shared/records/categories.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { errorFlash } from "#templates/admin/admin-page.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  catalogParagraph,
  defineRecordPages,
  deleteLinkColumn,
} from "#templates/admin/resource-pages.tsx";
import { itemLinkGridLabels } from "#templates/components/item-link-checkboxes.tsx";
import {
  GroupCheckboxes,
  type LinkedItemOption,
  ListingCheckboxes,
  toLinkedItemOptions,
} from "#templates/components/linked-items.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import {
  getCategoryCreateForm,
  getCategoryForm,
} from "#templates/fields/category.ts";
import type { AdminSession, Category, LinkableItem, NamedRecord } from "#types";

/** One parent option the page offers, already filtered to legal parents. */
export type CategoryParentOption = Pick<Category, "id" | "name"> & {
  depth: number;
};

/** The parent selector shared by the create and edit pages. */
const CategoryParentField = ({
  parentOptions,
  selectedParentValue,
}: {
  parentOptions: readonly CategoryParentOption[];
  selectedParentValue: string;
}): JSX.Element => (
  <>
    <label for="category-parent">{t("categories.form.parent")}</label>
    <select id="category-parent" name="parentCategoryId">
      <option selected={selectedParentValue === ""} value="">
        {t("categories.form.parent_none")}
      </option>
      {parentOptions.map((option) => {
        const value = String(option.id);
        return (
          <option selected={value === selectedParentValue} value={value}>
            {categoryLabel(option.depth, option.name)}
          </option>
        );
      })}
    </select>
  </>
);

/** The create page's field body. */
export const CategoryCreateFields = ({
  parentOptions,
}: {
  parentOptions: readonly CategoryParentOption[];
}): JSX.Element => (
  <fieldset>
    <legend>{t("categories.form.details")}</legend>
    <Raw html={getCategoryCreateForm().render()} />
    <CategoryParentField parentOptions={parentOptions} selectedParentValue="" />
  </fieldset>
);

/** The entity page's Edit tab: the category fields and linked listings/groups. */
export const CategoryEditPanel = ({
  category,
  error,
  groups,
  listings,
  parentOptions,
  selectedGroupIds,
  selectedListingIds,
  selectedParentValue,
  values,
}: {
  category: Category;
  error?: string;
  groups: readonly NamedRecord[];
  listings: readonly LinkableItem[];
  parentOptions: readonly CategoryParentOption[];
  selectedGroupIds: readonly number[];
  selectedListingIds: readonly number[];
  selectedParentValue: string;
  values?: FormRenderValuesFor<ReturnType<typeof getCategoryForm>["fields"]>;
}): JSX.Element => (
  <>
    {errorFlash(error)}
    <SaveForm
      action={adminPath("categoryEdit", { id: category.id })}
      submitLabel={t("common.save_changes")}
    >
      <fieldset>
        <legend>{t("categories.form.details")}</legend>
        <Raw
          html={getCategoryForm().render(
            values ?? {
              description: category.description,
              name: category.name,
              slug: category.slug,
            },
          )}
        />
        <CategoryParentField
          parentOptions={parentOptions}
          selectedParentValue={selectedParentValue}
        />
      </fieldset>
      <CategoryLinkFields
        kind="listings"
        options={toLinkedItemOptions(listings, selectedListingIds)}
      />
      <CategoryLinkFields
        kind="groups"
        options={toLinkedItemOptions(groups, selectedGroupIds)}
      />
    </SaveForm>
  </>
);

/** One linked-item checkbox section on the category edit form. */
const CategoryLinkFields = ({
  kind,
  options,
}: {
  kind: "groups" | "listings";
  options: readonly LinkedItemOption[];
}): JSX.Element => {
  const prefix = `categories.${kind}`;
  const heading = `${prefix}.heading`;
  const Checkboxes = kind === "groups" ? GroupCheckboxes : ListingCheckboxes;
  return options.length === 0 ? (
    <>
      <h2>{t(heading)}</h2>
      <p>
        <em>{t(`${prefix}.empty`)}</em>
      </p>
    </>
  ) : (
    <>
      <Checkboxes
        labels={itemLinkGridLabels(heading, `${prefix}.count`)}
        options={options}
      />
      <p class="muted">{t(`${prefix}.save_note`)}</p>
    </>
  );
};

/** Linked listing and group counts per category id. */
type CategoryCounts = {
  readonly groups: ReadonlyMap<number, number>;
  readonly listings: ReadonlyMap<number, number>;
};

/** The list columns. The name always links to the read-only Overview tab. */
const categoryColumns = (counts: CategoryCounts): TableColumn<Category>[] => [
  translatedTableColumn<Category>("common.name", (category) => (
    <a href={adminPath("category", { id: category.id })}>{category.name}</a>
  )),
  translatedTableColumn<Category>("categories.list.listings", (category) =>
    String(counts.listings.get(category.id) ?? 0),
  ),
  translatedTableColumn<Category>("categories.list.groups", (category) =>
    String(counts.groups.get(category.id) ?? 0),
  ),
  deleteLinkColumn((category) =>
    adminPath("categoryDelete", { id: category.id }),
  ),
];

/** Top-level categories in one reorderable table, followed by a separate
 *  reorderable table for each parent category that has subcategories. */
const categoryTables = (
  rows: readonly Category[],
  counts: CategoryCounts,
): JSX.Element => {
  const table = defineTable(categoryColumns(counts));
  const reorder = ORDERED_LISTS.category.column();
  const roots = categoryChildren(rows, null);
  const childGroups = rows
    .map((parent) => ({
      children: categoryChildren(rows, parent.id),
      parent,
    }))
    .filter(({ children }) => children.length > 0);
  return (
    <>
      {renderTable(table, roots, { reorder })}
      {childGroups.map(({ children, parent }) => (
        <>
          <h2>
            {t("categories.list.subcategories_of", { name: parent.name })}
          </h2>
          {renderTable(table, children, { reorder })}
        </>
      ))}
    </>
  );
};

/** The list page, with drag-and-drop sibling tables and item counts. */
export const categoryListPage = (counts: CategoryCounts) =>
  defineRecordPages(categoryRecord, {
    list: {
      empty: catalogParagraph("categories.no_categories"),
      guide: true,
      render: (rows) => categoryTables(rows, counts),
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

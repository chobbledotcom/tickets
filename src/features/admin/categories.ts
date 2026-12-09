/**
 * Admin category management routes. The category record owns its transactional
 * writes and delete guard. Parent and listing links sit outside the shared
 * field list.
 */

import {
  categoryGroupLinks,
  categoryHasChildren,
  categoryListingLinks,
  categoryOrder,
  getAdminCategories,
  isCategorySlugTaken,
} from "#db/categories.ts";
import { getGroupsInOrder, groups } from "#db/groups.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import {
  getAllListings,
  getListingsWithCountsByIds,
} from "#db/listings/records.ts";
import { generateUniqueEntitySlug } from "#db/slug-registry.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import {
  customSection,
  defineEntityPage,
  deleteActionTab,
  overviewTab,
  summarySection,
} from "#routes/admin/entity-pages.ts";
import {
  editErrorRenderer,
  type RejectedEdit,
  writeFormTab,
} from "#routes/admin/entity-write-tab.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { adminPath } from "#shared/admin-surface.ts";
import {
  categoryChildren,
  categoryDescendantIds,
  categoryTree,
} from "#shared/category-tree.ts";
import type { FormParams } from "#shared/form-data.ts";
import { orderedListRoutes } from "#shared/ordered-list-routes.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { categoryRecord } from "#shared/records/categories.ts";
import {
  CATEGORY_FIELDS,
  type CategoryInput,
} from "#shared/records/category-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import { formFieldsInput, shownFieldKeys } from "#shared/rest/field-reads.ts";
import { recordPageIds } from "#shared/rest/record.ts";
import { loadWithSession, recordPages } from "#shared/rest/record-pages.ts";
import { normalizeSlug } from "#shared/slug.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  CategoryEditPanel,
  type CategoryParentOption,
  categoryDeletePage,
  categoryListPage,
  categoryNewPage,
} from "#templates/admin/categories.tsx";
import type { SummaryRow } from "#templates/admin/entity-pages.tsx";
import { LinkList } from "#templates/components/item-list.tsx";
import {
  type CategoryCreateFormValues,
  type CategoryFormValues,
  getCategoryCreateForm,
  getCategoryForm,
} from "#templates/fields/category.ts";
import { MarkdownProse } from "#templates/public/shared.tsx";
import type { Category } from "#types";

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
  if (!form.getPositiveIdArray("listingIds").ok) {
    return t("categories.listings_bad_choice");
  }
  return form.getPositiveIdArray("groupIds").ok
    ? null
    : t("categories.groups_bad_choice");
};

const shownCategoryFields = (): ReadonlySet<string> =>
  shownFieldKeys(CATEGORY_FIELDS, getCategoryCreateForm().fields, []);

/** One category write input from a form and its generated or submitted slug. */
const categoryInput = (
  values: CategoryCreateFormValues,
  form: FormParams,
  slug: string,
  links?: { groupIds: readonly number[]; listingIds: readonly number[] },
): CategoryInput => ({
  ...formFieldsInput(CATEGORY_FIELDS, values, shownCategoryFields()),
  ...(links === undefined ? {} : links),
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
  categoryInput(values, form, normalizeSlug(values.slug), {
    groupIds: form.getNumberArray("groupIds"),
    listingIds: form.getNumberArray("listingIds"),
  });

/** The Edit tab's panel, with the parents the loaded categories allow and the
 *  listings and groups the category can link. */
const loadCategoryLinkIds = async (categoryId: number) => {
  const [listingIds, groupIds] = await Promise.all([
    categoryListingLinks.itemIdsForCategory(categoryId),
    categoryGroupLinks.itemIdsForCategory(categoryId),
  ]);
  return { groupIds, listingIds };
};

const loadEditPanel = async (
  category: Category,
  rejected?: RejectedEdit,
): Promise<JSX.Element> => {
  const [all, allListings, allGroups, { groupIds, listingIds }] =
    await Promise.all([
      getAdminCategories(),
      getAllListings(),
      groups.getAll(),
      loadCategoryLinkIds(category.id),
    ]);
  const storedParent =
    category.parentCategoryId === null ? "" : String(category.parentCategoryId);
  return CategoryEditPanel({
    category,
    ...(rejected === undefined ? {} : { error: rejected.error }),
    groups: allGroups,
    listings: allListings,
    parentOptions: parentOptionsFor(all, category.id),
    selectedGroupIds:
      rejected === undefined
        ? new Set(groupIds)
        : new Set(rejected.form.getNumberArray("groupIds")),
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

/** One overview summary row showing linked records, or an empty fallback. */
const linkedSummaryRow = (
  labelKey: string,
  items: readonly { id: number; name: string }[],
  destination: "category" | "group" | "listing",
  emptyKey: string,
): SummaryRow => ({
  labelKey,
  value:
    items.length > 0
      ? LinkList({
          items: items.map((item) => ({
            href: adminPath(destination, { id: item.id }),
            label: item.name,
          })),
        })
      : t(emptyKey),
});

/** The read-only Overview summary rows for one category. */
const loadOverviewRows = async (category: Category): Promise<SummaryRow[]> => {
  const [all, { groupIds, listingIds }] = await Promise.all([
    getAdminCategories(),
    loadCategoryLinkIds(category.id),
  ]);
  const [listingsRaw, linkedGroups] = await Promise.all([
    getListingsWithCountsByIds(listingIds),
    getGroupsInOrder(groupIds),
  ]);
  const listings = compact(listingsRaw);
  const parent =
    category.parentCategoryId === null
      ? undefined
      : all.find((entry) => entry.id === category.parentCategoryId);
  const children = categoryChildren(all, category.id);
  const publicPath = `/category/${category.slug}`;
  return [
    { labelKey: "common.name", value: category.name },
    { labelKey: "common.slug", value: category.slug },
    {
      href: publicPath,
      labelKey: "categories.overview.public_url",
      value: publicPath,
    },
    parent === undefined
      ? {
          labelKey: "categories.form.parent",
          value: t("categories.form.parent_none"),
        }
      : {
          href: adminPath("category", { id: parent.id }),
          labelKey: "categories.form.parent",
          value: parent.name,
        },
    linkedSummaryRow(
      "categories.overview.subcategories",
      children,
      "category",
      "common.none",
    ),
    linkedSummaryRow(
      "categories.listings.heading",
      listings,
      "listing",
      "categories.listings.empty",
    ),
    linkedSummaryRow(
      "categories.groups.heading",
      linkedGroups,
      "group",
      "categories.groups.empty",
    ),
  ];
};

const loadOverviewDescription = async (
  category: Category,
): Promise<JSX.Element | null> => {
  if (category.description === "") return null;
  await addPageImageUrls([category.description]);
  return MarkdownProse({ markdown: category.description });
};

export const categoryPage = defineEntityPage<Category>({
  destination: recordPageIds(categoryRecord).destination,
  guide: true,
  load: loadWithSession(categoryRecord.load),
  navRoute: categoryRecord.list,
  recordId: (category) => category.id,
  tabs: [
    overviewTab([
      summarySection(loadOverviewRows),
      customSection(loadOverviewDescription),
    ]),
    writeFormTab<Category>("edit", "entity.tab.edit", (category) =>
      loadEditPanel(category),
    ),
    deleteActionTab("categories.delete.submit", "categoryDelete"),
  ],
  titleOf: (category) => category.name,
});

/** Reorder a category within its sibling group (same parentCategoryId). */
const categoryOrderRoutes = orderedListRoutes(ORDERED_LISTS.category, {
  order: categoryOrder,
  rows: async (_parent, targetId) => {
    const all = await getAdminCategories();
    const target = all.find((category) => category.id === targetId);
    return target === undefined
      ? []
      : categoryChildren(all, target.parentCategoryId);
  },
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
  renderList: async (rows, session, success) => {
    const [listings, groupsCount] = await Promise.all([
      categoryListingLinks.counts(),
      categoryGroupLinks.counts(),
    ]);
    return categoryListPage({ groups: groupsCount, listings })(
      rows,
      session,
      success,
      undefined,
    );
  },
  renderNew: async (session, error) => {
    const all = await getAdminCategories();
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
  ...categoryOrderRoutes,
});

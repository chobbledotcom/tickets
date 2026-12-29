/**
 * Admin category management routes. The category record owns its transactional
 * writes and delete guard. Parent and listing links sit outside the shared
 * field list.
 */

import * as v from "valibot";
import { choicePart } from "#db/choice-part.ts";
import {
  combinePageParts,
  pageRows,
  projectPart,
  readPart,
} from "#db/fill-together.ts";
import { groupChoicesPart } from "#db/groups.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { listingOptionsPart } from "#db/listings/catalog.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { readRows } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { type Expr, equal, inQuery, or } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Query } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { generateUniqueEntitySlug } from "#db/slug-registry.ts";
import {
  defineEntityPage,
  deleteActionTab,
  overviewTab,
  panelPart,
} from "#features/admin/entity-pages.ts";
import {
  editErrorRenderer,
  type RejectedEdit,
  writeFormTab,
} from "#features/admin/entity-write-tab.ts";
import {
  defineAdminRoutes,
  recordRoutes,
} from "#features/admin/route-tables.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { FormValues } from "#shared/forms/definition.ts";
import { orderedListRoutes } from "#shared/ordered-list-routes.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { requireValue } from "#shared/required-value.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPageIds } from "#shared/rest/record.ts";
import { listWith } from "#shared/rest/record-list.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { normalizeSlug } from "#shared/slug.ts";
import {
  PositiveIntSchema,
  parsePositiveInt,
} from "#shared/validation/number.ts";
import {
  parseParams,
  repeatedParam,
  singleParam,
} from "#shared/validation/params.ts";
import { blankOr } from "#shared/validation/string.ts";
import type { SummaryRow } from "#templates/admin/entity-pages.tsx";
import { LinkList } from "#templates/components/item-list.tsx";
import { MarkdownProse } from "#templates/public/shared.tsx";
import type { Category } from "#types";
import {
  CategoryEditPanel,
  type CategoryParentOption,
  categoryDeletePage,
  categoryListPage,
  categoryNewPage,
} from "./admin-templates.tsx";
import {
  adminCategoryRowsPart,
  categoryGroupLinks,
  categoryHasChildrenPart,
  categoryListingLinks,
  isCategorySlugTaken,
  withCategoryOrder,
} from "./db.ts";
import { CATEGORY_FIELDS, type CategoryInput } from "./fields.ts";
import { categoryForms } from "./form.ts";
import { categoryRecord } from "./record.ts";
import {
  categoryChildren,
  categoryDescendantIds,
  categoryTree,
  inCategoryOrder,
} from "./tree.ts";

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

const extraFieldsSchema = () =>
  v.object({
    groupIds: repeatedParam(
      PositiveIntSchema,
      t("categories.groups_bad_choice"),
    ),
    listingIds: repeatedParam(
      PositiveIntSchema,
      t("categories.listings_bad_choice"),
    ),
    parentCategoryId: singleParam(
      blankOr(PositiveIntSchema, null),
      t("error.category_parent_missing"),
    ),
  });

/** Check the page controls outside the shared form schema. */
const validateExtraFields = (form: FormParams): string | null => {
  const parsed = parseParams(form, extraFieldsSchema());
  return parsed.ok ? null : parsed.error;
};

const categoryFieldsInput = formInput(CATEGORY_FIELDS);

/** One category write input from a form and its generated or submitted slug. */
const categoryInput = (
  values: FormValues<typeof categoryForms.create>,
  form: FormParams,
  slug: string,
  links?: { groupIds: readonly number[]; listingIds: readonly number[] },
): CategoryInput => ({
  ...categoryFieldsInput(values),
  ...links,
  parentCategoryId: parentIdOf(form),
  slug,
});

const toCreateInput = async (
  values: FormValues<typeof categoryForms.create>,
  form: FormParams,
): Promise<CategoryInput> => {
  const { slug } = await generateUniqueEntitySlug(isCategorySlugTaken);
  return categoryInput(values, form, slug);
};

const toEditInput = (
  values: FormValues<typeof categoryForms.edit>,
  form: FormParams,
): CategoryInput =>
  categoryInput(values, form, normalizeSlug(values.slug), {
    groupIds: form.getNumberArray("groupIds"),
    listingIds: form.getNumberArray("listingIds"),
  });

/** The Edit tab's panel, with the parents the loaded categories allow and the
 *  listings and groups the category can link. */
const editPart = (id: number, rejected?: RejectedEdit) =>
  combinePageParts(
    {
      all: adminCategoryRowsPart(),
      groups: choicePart({
        options: groupChoicesPart(),
        selected:
          rejected?.form.getNumberArray("groupIds") ??
          categoryGroupLinks.itemIdsPart(id),
      }),
      listings: choicePart({
        options: listingOptionsPart(),
        selected:
          rejected?.form.getNumberArray("listingIds") ??
          categoryListingLinks.itemIdsPart(id),
      }),
    },
    (data) => data,
  );

const editPanel = (rejected?: RejectedEdit) =>
  panelPart<Category, Awaited<ReturnType<ReturnType<typeof editPart>["rows"]>>>(
    (id) => editPart(id, rejected),
    ({ all, groups, listings }, category) => {
      const storedParent =
        category.parentCategoryId === null
          ? ""
          : String(category.parentCategoryId);
      return CategoryEditPanel({
        category,
        ...(rejected === undefined ? {} : { error: rejected.error }),
        groups: groups.options,
        listings: listings.options,
        parentOptions: parentOptionsFor(all, category.id),
        selectedGroupIds: groups.selected,
        selectedListingIds: listings.selected,
        selectedParentValue:
          rejected === undefined
            ? storedParent
            : rejected.form.getString("parentCategoryId"),
        ...(rejected === undefined
          ? {}
          : { values: rejected.form.toRenderValues() }),
      });
    },
  );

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

const linkedNames = <Link extends { sortOrder: Expr<number> }, First>(
  links: Query<Link, First>,
  target: (link: Link) => Pick<Node<"groups" | "listings">, "id" | "name">,
) => {
  const ordered = links.orderBy((link) => [link.sortOrder, target(link).id]);
  return pageRows(
    ordered.select((link) => {
      const { id, name } = target(link);
      return { id, name };
    }),
  );
};

const overviewLinksPart = (id: number) => {
  const parentId = from(tables.categories)
    .as("currentCategory")
    .where({ id })
    .values((category) => category.parentCategoryId);
  const family = from(tables.categories).where((row) =>
    or(
      equal(row.parentCategoryId, id),
      inQuery<number | null>(row.id, parentId),
    ),
  );
  const groups = from(tables.category_groups, { group: {} }).where({
    categoryId: id,
  });
  const tickets = from(tables.category_listings, { listing: {} }).where({
    categoryId: id,
  });
  return combinePageParts(
    {
      linkedGroups: linkedNames(groups, (link) => link.group),
      listings: linkedNames(tickets, (link) => link.listing),
      relatives: pageRows(
        family.pick("id", "name", "sortOrder", "parentCategoryId"),
      ),
    },
    (links) => links,
  );
};

/** The read-only Overview summary rows and description for one category. */
const overviewPanel = panelPart<
  Category,
  ReturnType<ReturnType<typeof overviewLinksPart>["rows"]> extends infer R
    ? Awaited<R>
    : never
>(
  overviewLinksPart,
  async ({ linkedGroups, listings, relatives }, category) => {
    const children = categoryChildren(relatives, category.id);
    const parent = relatives.find(
      (entry) => entry.id === category.parentCategoryId,
    );
    const publicPath = `/category/${category.slug}`;
    const rows: SummaryRow[] = [
      { labelKey: "common.name", value: category.name },
      { labelKey: "common.slug", value: category.slug },
      {
        ...(settingsRead.features.site && settingsRead.features.categories
          ? { href: publicPath }
          : {}),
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
    const hasDescription = category.description !== "";
    if (hasDescription) await addPageImageUrls([category.description]);
    return [
      { kind: "summary", rows },
      ...(hasDescription
        ? [
            {
              html: MarkdownProse({ markdown: category.description }),
              kind: "custom" as const,
            },
          ]
        : []),
    ];
  },
);

export const categoryPage = defineEntityPage<Category>({
  destination: recordPageIds(categoryRecord).destination,
  entityPart: recordsOf(tables.categories).onePart,
  guide: true,
  navRoute: categoryRecord.list,
  tabs: [
    overviewTab(overviewPanel),
    writeFormTab<Category>("edit", "entity.tab.edit", editPanel()),
    deleteActionTab("categories.delete.submit", "categoryDelete"),
  ],
  titleOf: (category) => category.name,
});

/** Reorder a category within its sibling group (same parentCategoryId). */
const categoryOrderRoutes = orderedListRoutes(ORDERED_LISTS.category, {
  withOrder: withCategoryOrder,
});

/** Count each set apart. A join of both sets multiplies the totals. */
const loadCategoryList = async () => {
  const statement = from(tables.categories).select((category) => ({
    groupCount: categoryGroupLinks.countFor(category.id),
    id: category.id,
    listingCount: categoryListingLinks.countFor(category.id),
    name: category.name,
    parentCategoryId: category.parentCategoryId,
    sortOrder: category.sortOrder,
  }));
  return inCategoryOrder(await runWithPrimaryReads(() => readRows(statement)));
};

const pages = recordPages(categoryRecord, {
  deleteGuardInTx: true,
  deleteGuardPart: (id) =>
    projectPart(categoryHasChildrenPart(id), (has) =>
      has ? t("error.category_has_children") : null,
    ),
  editForm: categoryForms.edit(),
  form: categoryForms.create(),
  renderDelete: categoryDeletePage,
  renderEditError: editErrorRenderer(() => categoryPage, "edit", {
    part: editPanel,
  }),
  renderList: listWith(loadCategoryList, categoryListPage),
  renderNew: async (session, error) => {
    const all = await runWithPrimaryReads(() =>
      readPart(adminCategoryRowsPart()),
    );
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

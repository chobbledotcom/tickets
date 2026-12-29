/**
 * Categories table operations.
 *
 * A category has a sealed slug, name, and description, a nullable parent, and
 * an order among its siblings. Each category holds ordered listings and groups.
 */

import { hmacHash } from "#crypto/hashing.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import {
  indexedWrites,
  saveWritePair,
  unclaimedInTable,
} from "#db/blind-index-writes.ts";
import { choicePart } from "#db/choice-part.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import {
  combinePageParts,
  pageExists,
  pageRows,
  primaryPageRows,
  projectPageRows,
  projectPart,
  readPart,
  whenPart,
} from "#db/fill-together.ts";
import { membershipDiff } from "#db/groups/statements.ts";
import { defineOrderedCollection } from "#db/ordered-collection.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { readExists } from "#db/read.ts";
import { existsOn, rowValuesOf } from "#db/record-table.ts";
import {
  countAll,
  type Expr,
  equal,
  type IdFilter,
  idFilterSql,
  queryWhenIds,
  wholeCondition,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type RowsStatement,
  sql,
  sqlList,
  sqlName,
  sqlRows,
  typedSql,
} from "#db/sql.ts";
import { byHashedKey, sluggedRowCache } from "#db/table-cache.ts";
import { missingIdsInTableTx, refuseTheWriteOn } from "#db/transaction.ts";
import { deleteFrom } from "#db/write.ts";
import { identity, mapById } from "#fp";
import type { ChangeOrder, MoveOutcome } from "#shared/reorder.ts";
import { errorResult, okResult, type Result, refuse } from "#shared/result.ts";
import type { Category } from "#types";
import type { CategoryInput } from "./fields.ts";
import {
  categoryParentError,
  compareCategories,
  inCategoryOrder,
} from "./tree.ts";

/** Every category, keyed by id and by slug index. */
const categories = sluggedRowCache(tables.categories);

/** The place an operator drags each category to among its siblings. */
const categoryOrder = defineOrderedCollection({
  key: "id",
  scope: "parent_category_id",
  start: 1,
  table: "categories",
});

const siblingsOf = (id: number) =>
  from(tables.categories)
    .join("target", tables.categories, (category) =>
      wholeCondition(
        sql`${category.parentCategoryId} IS ${category.target.parentCategoryId}`,
      ),
    )
    .where((category) => equal(category.target.id, id))
    .pick("id", "name", "sortOrder", "parentCategoryId");

/** Read and change one sibling order under the same write lock. */
export const withCategoryOrder = (
  id: number,
  change: ChangeOrder<number>,
): Promise<MoveOutcome> =>
  withTransaction(async (transaction) => {
    const siblings = resultRows(await transaction.execute(siblingsOf(id)));
    const [first] = siblings;
    if (first === undefined) return "missing";
    const keys = siblings.toSorted(compareCategories).map((row) => row.id);
    return change(keys, (order) =>
      categoryOrder.arrange({
        keys: order,
        scope: first.parentCategoryId,
        transaction,
      }),
    );
  });

/** Every category in tree order, ready to join a shared page batch. */
export const allCategoriesPart = () =>
  projectPart(categories.allPart(), inCategoryOrder);

/** Every category, in tree order (cached for public reads). */
export const getAllCategories = async (): Promise<Category[]> =>
  inCategoryOrder(await categories.getAll());

/** Admin forms need the depth from categoryTree. Run the batch on the primary. */
export const adminCategoryRowsPart = () =>
  pageRows(from(tables.categories).everyColumn());

export const adminCategoriesPart = () =>
  projectPart(
    primaryPageRows(from(tables.categories).everyColumn()),
    inCategoryOrder,
  );

export const getAdminCategories = async (): Promise<Category[]> =>
  inCategoryOrder(
    await runWithPrimaryReads(() => readPart(adminCategoryRowsPart())),
  );

/** Keep the public tree order without the category content. */
export const categoryLinksPart = (enabled: boolean) =>
  projectPageRows(
    enabled
      ? from(tables.categories).pick(
          "id",
          "parentCategoryId",
          "sortOrder",
          "name",
          "slug",
        )
      : null,
    (rows) => inCategoryOrder(rows),
    categories.needsPrimary,
  );

/** Read one category by its public slug. */
export const getCategoryBySlug = byHashedKey(categories);

/** One category row by its hashed slug, for a shared page batch. */
export const categoryBySlugIndexPart = (slugIndex: BlindIndex) =>
  projectPageRows(
    from(tables.categories).where({ slugIndex }).everyColumn(),
    ([row]) => row ?? null,
    categories.needsPrimary,
  );

/** Whether a category slug is already in use. */
export const isCategorySlugTaken = async (slug: string): Promise<boolean> =>
  readExists(
    from(tables.categories).where({ slugIndex: await hmacHash(slug) }),
  );

/** Whether the category has at least one child category. */
export const categoryHasChildrenPart = (id: number) =>
  pageExists(from(tables.categories).where({ parentCategoryId: id }).probe());

/** Why a category save writes nothing. */
export type CategorySaveFailure =
  | "groups_bad_choice"
  | "listings_bad_choice"
  | "notFound"
  | "parent_cycle"
  | "parent_missing"
  | "slug_taken";

/** Why a category delete writes nothing. */
export type CategoryDeleteFailure = "has_children";

/** Why any category write refuses. */
export type CategoryFailure = CategorySaveFailure | CategoryDeleteFailure;

const indexed = indexedWrites({
  columns: (input: CategoryInput) => rowValuesOf(tables.categories, input),
  index: {
    field: "slugIndex",
    of: (input: CategoryInput) => hmacHash(input.slug),
    taken: "slug_taken",
    unclaimed: unclaimedInTable("slug_index", tables.categories.name),
  },
  table: tables.categories,
});

/** The category parent links, read on the open transaction. */
const categoryParentLinksTx = async (
  tx: TxScope,
): Promise<Map<number, number | null>> => {
  const rows = resultRows(
    await tx.execute(from(tables.categories).pick("id", "parentCategoryId")),
  );
  return mapById(
    (row: { id: number; parentCategoryId: number | null }) =>
      row.parentCategoryId,
  )(rows);
};

type CategoryItemLinkRow = {
  categoryId: number;
  itemId: number;
  sortOrder: number;
};

type LinkSide = "categoryId" | "itemId";

const whenNonEmpty = <T, R>(
  items: readonly T[],
  build: (nonEmpty: readonly T[]) => R,
): R[] => (items.length === 0 ? [] : [build(items)]);

const requireLinkedCategoriesTx = async (
  tx: TxScope,
  ids: readonly number[],
): Promise<void> => {
  const missing = await missingIdsInTableTx(tx, "categories", ids);
  refuseTheWriteOn(
    missing.length === 0 ? null : "category_ids must name existing categories",
  );
};

const linkIds = (rows: readonly CategoryItemLinkRow[], value: LinkSide) =>
  rows.map((row) => Number(row[value]));

const groupedLinkIds = (
  rows: readonly CategoryItemLinkRow[],
  key: LinkSide,
  value: LinkSide,
) => {
  const grouped = Map.groupBy(rows, (row) => Number(row[key]));
  return (id: number) => linkIds(grouped.get(id) ?? [], value);
};

/** Ordered many-to-many link operations shared by `category_listings` and
 *  `category_groups`: batched reads and transactional sync from either
 *  the category side or the item side. */
const defineCategoryLinkTable = (
  tableName: "category_groups" | "category_listings",
  itemColumn: "group_id" | "listing_id",
) => {
  const tableSql = sqlName(tableName);
  const itemSql = sqlName(itemColumn);
  const categorySql = sqlName("category_id");
  const orderSql = sqlName("sort_order");
  const sideSql = (side: LinkSide) =>
    side === "categoryId" ? categorySql : itemSql;

  const selectByIds = (side: LinkSide, ids: IdFilter) =>
    typedSql<RowsStatement<CategoryItemLinkRow>>(
      sql`SELECT ${categorySql} AS categoryId, ${itemSql} AS itemId, ${orderSql} AS sortOrder
          FROM ${tableSql}
         WHERE ${sideSql(side)} IN (${idFilterSql(ids)})
         ORDER BY ${orderSql} ASC, ${categorySql} ASC, ${itemSql} ASC`,
    );

  const idsPart = (key: LinkSide, value: LinkSide, id: number) =>
    projectPageRows(selectByIds(key, [id]), (rows) => linkIds(rows, value));

  const idsByKeyPart = (key: LinkSide, value: LinkSide, ids: IdFilter) =>
    projectPageRows(
      queryWhenIds(ids, () => selectByIds(key, ids)),
      (rows) => groupedLinkIds(rows, key, value),
    );

  const maxSortOrderByCategoryTx = async (
    tx: TxScope,
    categoryIds: readonly number[],
  ): Promise<Map<number, number>> => {
    const { rows } = await tx.execute(
      sql`SELECT ${categorySql} AS category_id, MAX(${orderSql}) AS max_order
            FROM ${tableSql}
           WHERE ${categorySql} IN (${sqlList(categoryIds)})
           GROUP BY ${categorySql}`,
    );
    return new Map(
      rows.map((row) => [Number(row.category_id), Number(row.max_order)]),
    );
  };

  const sync =
    (
      keySide: LinkSide,
      valueSide: LinkSide,
      buildAdded: (
        tx: TxScope,
        keyId: number,
        added: number[],
        current: readonly CategoryItemLinkRow[],
      ) => Promise<readonly [number, number, number][]>,
      validate?: typeof requireLinkedCategoriesTx,
    ) =>
    async (
      tx: TxScope,
      keyId: number,
      nextIds: readonly number[] | undefined,
    ): Promise<void> => {
      if (nextIds === undefined) return;
      await validate?.(tx, nextIds);
      const current = resultRows<CategoryItemLinkRow>(
        await tx.execute(selectByIds(keySide, [keyId])),
      );
      const { added, removed } = membershipDiff(
        new Set(current.map((row) => Number(row[valueSide]))),
        new Set(nextIds),
      );
      if (removed.length === 0 && added.length === 0) return;
      const tuples =
        added.length === 0 ? [] : await buildAdded(tx, keyId, added, current);
      await tx.batch([
        ...whenNonEmpty(
          removed,
          (ids) =>
            sql`DELETE FROM ${tableSql} WHERE ${sideSql(keySide)} = ${keyId}
                   AND ${sideSql(valueSide)} IN (${sqlList(ids)})`,
        ),
        ...whenNonEmpty(
          tuples,
          (rows) =>
            sql`INSERT INTO ${tableSql} (${categorySql}, ${itemSql}, ${orderSql})
                VALUES ${sqlRows(rows)}`,
        ),
      ]);
    };

  return {
    categoriesByItemWhenEnabledPart: (ids: IdFilter) =>
      whenPart(
        settingsRead.features.categories,
        () => idsByKeyPart("itemId", "categoryId", ids),
        () => [] as number[],
      ),
    choicesWhenEnabledPart: (id: number) =>
      whenPart(
        settingsRead.features.categories,
        () =>
          choicePart({
            options: adminCategoryRowsPart(),
            selected: idsPart("itemId", "categoryId", id),
          }),
        null,
      ),
    copyItemCategoriesStatement: (sourceItemId: number, newItemId: number) =>
      sql`INSERT INTO ${tableSql} (${categorySql}, ${itemSql}, ${orderSql})
          SELECT src.${categorySql}, ${newItemId},
            COALESCE((
              SELECT MAX(existing.${orderSql})
              FROM ${tableSql} AS existing
              WHERE existing.${categorySql} = src.${categorySql}
            ), -1) + 1
          FROM ${tableSql} AS src
          WHERE src.${itemSql} = ${sourceItemId}`,
    countFor: (categoryId: Expr<number>) =>
      from(tables[tableName])
        .where((link) => equal(link.categoryId, categoryId))
        .aggregate(countAll),
    itemIdsPart: (id: number) => idsPart("categoryId", "itemId", id),
    itemsByCategoryPart: (ids: IdFilter) =>
      idsByKeyPart("categoryId", "itemId", ids),
    setCategoryItemsTx: sync(
      "categoryId",
      "itemId",
      (_tx, categoryId, added, current) => {
        const nextOrder =
          current.reduce(
            (highest, link) => Math.max(highest, Number(link.sortOrder)),
            -1,
          ) + 1;
        return Promise.resolve(
          added.map(
            (itemId, index) => [categoryId, itemId, nextOrder + index] as const,
          ),
        );
      },
    ),
    setItemCategoriesTx: sync(
      "itemId",
      "categoryId",
      async (tx, itemId, added) => {
        const maxByCategory = await maxSortOrderByCategoryTx(tx, added);
        return added.map(
          (catId) =>
            [catId, itemId, (maxByCategory.get(catId) ?? -1) + 1] as const,
        );
      },
      requireLinkedCategoriesTx,
    ),
  };
};

/** Link table operations for `category_listings`. */
export const categoryListingLinks = defineCategoryLinkTable(
  "category_listings",
  "listing_id",
);
/** Link table operations for `category_groups`. */
export const categoryGroupLinks = defineCategoryLinkTable(
  "category_groups",
  "group_id",
);

/** Linked listing and group lookups for each selected category. */
export const categoryLinksByCategoriesPart = (categoryIds: IdFilter) =>
  combinePageParts(
    {
      groupsOf: categoryGroupLinks.itemsByCategoryPart(categoryIds),
      listingsOf: categoryListingLinks.itemsByCategoryPart(categoryIds),
    },
    identity,
  );

/** Check parent placement and submitted listing/group ids before writing. */
const validateCategorySaveTx = async (
  tx: TxScope,
  id: number | null,
  input: CategoryInput,
): Promise<CategorySaveFailure | null> => {
  if (input.parentCategoryId !== null) {
    const parentError = categoryParentError(
      await categoryParentLinksTx(tx),
      id,
      input.parentCategoryId,
    );
    if (parentError !== null) return parentError;
  }
  if (input.listingIds !== undefined) {
    const missing = await missingIdsInTableTx(tx, "listings", input.listingIds);
    if (missing.length > 0) return "listings_bad_choice";
  }
  if (input.groupIds !== undefined) {
    const missing = await missingIdsInTableTx(tx, "groups", input.groupIds);
    if (missing.length > 0) return "groups_bad_choice";
  }
  return null;
};

/** Save a new category (`id` null) or update a stored one in one transaction. */
export const categoryWrites = saveWritePair<
  CategoryInput,
  Category,
  CategorySaveFailure
>(async (tx, id, input) => {
  const refusal = await validateCategorySaveTx(tx, id, input);
  if (refusal !== null) return errorResult(refusal);
  const saved =
    id === null
      ? await indexed.create(
          input,
          async (transaction) => ({
            sortOrder: await categoryOrder.next({
              scope: input.parentCategoryId,
              transaction,
            }),
          }),
          tx,
        )
      : await indexed.update(id, input, tx);
  if (!saved.ok) return saved;
  const { id: categoryId } = saved.value;
  await categoryListingLinks.setCategoryItemsTx(
    tx,
    categoryId,
    input.listingIds,
  );
  await categoryGroupLinks.setCategoryItemsTx(tx, categoryId, input.groupIds);
  return saved;
});

/** Delete one category atomically when it holds no child categories. Listings
 *  and groups stay, and their category links leave. */
export const deleteCategory = (
  id: number,
): Promise<Result<null, CategoryDeleteFailure>> =>
  withTransaction(async (tx) => {
    if (
      await existsOn(
        tx,
        from(tables.categories).where({ parentCategoryId: id }),
      )
    ) {
      return refuse("has_children");
    }
    await tx.batch([
      deleteFrom(tables.category_listings).where({ categoryId: id }),
      deleteFrom(tables.category_groups).where({ categoryId: id }),
      deleteFrom(tables.categories).where({ id }),
    ]);
    return okResult(null);
  });

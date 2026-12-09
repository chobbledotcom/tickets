/**
 * Categories table operations.
 *
 * A category has a sealed slug, name, and description, a nullable parent, and
 * an order among its siblings. The category_listings table links listings to
 * categories in a per-category order.
 */

import { hmacHash } from "#crypto/hashing.ts";
import {
  indexedWrites,
  saveWritePair,
  unclaimedInTable,
} from "#db/blind-index-writes.ts";
import {
  queryAll,
  resultRows,
  type TxScope,
  withTransaction,
} from "#db/client.ts";
import { membershipDiff } from "#db/groups/statements.ts";
import { defineOrderedCollection } from "#db/ordered-collection.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { readExists } from "#db/read.ts";
import { allRowsById, existsOn, rowValuesOf } from "#db/record-table.ts";
import { readForIds } from "#db/rows-for-ids.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql, sqlList, sqlName, sqlRows } from "#db/sql.ts";
import { byHashedKey, sluggedRowCache } from "#db/table-cache.ts";
import { missingIdsInTableTx } from "#db/transaction.ts";
import { deleteFrom } from "#db/write.ts";
import { mapById, requiredMapValue } from "#fp";
import { categoryParentError, categoryTree } from "#shared/category-tree.ts";
import type { CategoryInput } from "#shared/records/category-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { Category } from "#types";

/** Every category, keyed by id and by slug index. */
const categories = sluggedRowCache(tables.categories, () =>
  allRowsById(tables.categories),
);

/** The place an operator drags each category to among its siblings. */
export const categoryOrder = defineOrderedCollection({
  key: "id",
  start: 1,
  table: "categories",
});

/** Every category, in tree order (cached for public reads). */
export const getAllCategories = async (): Promise<Category[]> =>
  categoryTree(await categories.getAll()).map(({ category }) => category);

/** Every category, in tree order, read from the primary for admin surfaces. */
export const getAdminCategories = async (): Promise<Category[]> =>
  categoryTree(
    await runWithPrimaryReads(() => allRowsById(tables.categories)),
  ).map(({ category }) => category);

/** Every category while the feature is on, else none. The public discovery
 *  pages use this so the feature switch also gates the read. */
export const getEnabledCategories = (enabled: boolean): Promise<Category[]> =>
  enabled ? getAllCategories() : Promise.resolve([]);

/** Read one category by its public slug. */
export const getCategoryBySlug = byHashedKey(categories);

/** Whether a category slug is already in use. */
export const isCategorySlugTaken = async (slug: string): Promise<boolean> =>
  readExists(
    from(tables.categories).where({ slugIndex: await hmacHash(slug) }),
  );

/** Whether the category has at least one child category. */
export const categoryHasChildren = (id: number): Promise<boolean> =>
  readExists(from(tables.categories).where({ parentCategoryId: id }));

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

const numericPairs = (
  rows: readonly Record<string, unknown>[],
  valueKey: string,
): Map<number, number> =>
  new Map(rows.map((row) => [Number(row.category_id), Number(row[valueKey])]));

/** Ordered many-to-many link operations shared by `category_listings` and
 *  `category_groups`: batched reads, counts, and transactional sync from either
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

  const selectByIds = (side: LinkSide, ids: readonly number[]) =>
    sql`SELECT ${categorySql} AS categoryId, ${itemSql} AS itemId, ${orderSql} AS sortOrder
          FROM ${tableSql}
         WHERE ${sideSql(side)} IN (${sqlList(ids)})
         ORDER BY ${orderSql} ASC, ${categorySql} ASC, ${itemSql} ASC`;

  const byKeys =
    (key: LinkSide, value: LinkSide) =>
    async (ids: readonly number[]): Promise<Map<number, number[]>> => {
      const rows = await readForIds(ids, () =>
        queryAll<CategoryItemLinkRow>(selectByIds(key, ids)),
      );
      const grouped = Map.groupBy(rows, (row) => Number(row[key]));
      return new Map(
        ids.map((id) => [
          id,
          (grouped.get(id) ?? []).map((row) => Number(row[value])),
        ]),
      );
    };

  const single =
    (reader: (ids: readonly number[]) => Promise<Map<number, number[]>>) =>
    async (id: number): Promise<number[]> =>
      requiredMapValue(await reader([id]), id);

  const counts = async (): Promise<Map<number, number>> =>
    numericPairs(
      await queryAll<{ category_id: number; item_count: number }>(
        sql`SELECT ${categorySql} AS category_id, COUNT(*) AS item_count
              FROM ${tableSql} GROUP BY ${categorySql}`,
      ),
      "item_count",
    );

  const maxSortOrderByCategoryTx = async (
    tx: TxScope,
    categoryIds: readonly number[],
  ): Promise<Map<number, number>> =>
    numericPairs(
      (
        await tx.execute(
          sql`SELECT ${categorySql} AS category_id, MAX(${orderSql}) AS max_order
                FROM ${tableSql}
               WHERE ${categorySql} IN (${sqlList(categoryIds)})
               GROUP BY ${categorySql}`,
        )
      ).rows,
      "max_order",
    );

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
    ) =>
    async (
      tx: TxScope,
      keyId: number,
      nextIds: readonly number[],
    ): Promise<void> => {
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

  const categoryIdsByItems = byKeys("itemId", "categoryId");
  const itemIdsByCategories = byKeys("categoryId", "itemId");

  return {
    categoryIdsByItems,
    categoryIdsForItem: single(categoryIdsByItems),
    counts,
    itemIdsByCategories,
    itemIdsForCategory: single(itemIdsByCategories),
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

/** Linked listing and group ids for each listed category, keyed by category id. */
export const getCategoryLinksByCategories = async (
  categoryIds: readonly number[],
): Promise<{
  groupIds: Map<number, number[]>;
  listingIds: Map<number, number[]>;
}> => ({
  groupIds: await categoryGroupLinks.itemIdsByCategories(categoryIds),
  listingIds: await categoryListingLinks.itemIdsByCategories(categoryIds),
});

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

/** The next sort order for a new sibling under `parentCategoryId` on `tx`. */
const nextSiblingOrderTx = async (
  tx: TxScope,
  parentCategoryId: number | null,
): Promise<number> => {
  const where =
    parentCategoryId === null
      ? sql`${sqlName("parent_category_id")} IS NULL`
      : sql`${sqlName("parent_category_id")} = ${parentCategoryId}`;
  const result = await tx.execute(
    sql`SELECT COALESCE(MAX(${sqlName("sort_order")}) + 1, 1) AS next_order
          FROM ${sqlName("categories")}
         WHERE ${where}`,
  );
  return Number(
    requireValue(
      resultRows<{ next_order: number }>(result)[0],
      "Next category sibling order missing",
    ).next_order,
  );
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
          async (innerTx) => ({
            sortOrder: await nextSiblingOrderTx(
              innerTx,
              input.parentCategoryId,
            ),
          }),
          tx,
        )
      : await indexed.update(id, input, tx);
  if (!saved.ok) return saved;
  if (input.listingIds !== undefined) {
    await categoryListingLinks.setCategoryItemsTx(
      tx,
      saved.value.id,
      input.listingIds,
    );
  }
  if (input.groupIds !== undefined) {
    await categoryGroupLinks.setCategoryItemsTx(
      tx,
      saved.value.id,
      input.groupIds,
    );
  }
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
      return errorResult("has_children");
    }
    await tx.batch([
      deleteFrom(tables.category_listings).where({ categoryId: id }),
      deleteFrom(tables.category_groups).where({ categoryId: id }),
      deleteFrom(tables.categories).where({ id }),
    ]);
    return okResult(null);
  });

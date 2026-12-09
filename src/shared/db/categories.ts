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
import { readExists, readRows } from "#db/read.ts";
import { allRowsById, existsOn, rowValuesOf } from "#db/record-table.ts";
import { among, equal, wholeCondition } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql, sqlList, sqlName } from "#db/sql.ts";
import { byHashedKey, sluggedRowCache } from "#db/table-cache.ts";
import { missingIdsInTableTx } from "#db/transaction.ts";
import { deleteFrom, insertingAll, type NewValues } from "#db/write.ts";
import { mapById, requiredMapValue } from "#fp";
import {
  categoryParentError,
  categoryTree,
  compareCategories,
} from "#shared/category-tree.ts";
import type { CategoryInput } from "#shared/records/category-fields.ts";
import type { ChangeOrder, MoveOutcome } from "#shared/reorder.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { Category } from "#types";

/** Every category, keyed by id and by slug index. */
const categories = sluggedRowCache(tables.categories, () =>
  allRowsById(tables.categories),
);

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

type CategoryListingRow = {
  categoryId: number;
  listingId: number;
  sortOrder: number;
};

/** The base ordered query over `category_listings` for any filter. */
const orderedCategoryLinkQuery = (
  where: Parameters<ReturnType<typeof from<"category_listings">>["where"]>[0],
) =>
  from(tables.category_listings)
    .where(where)
    .sortedBy("sortOrder", "categoryId", "listingId")
    .pick("categoryId", "listingId", "sortOrder");

/** The ordered listing links of one category or one listing on `tx`. */
const categoryListingRowsTx = async (
  where: { categoryId: number } | { listingId: number },
  tx: TxScope,
): Promise<CategoryListingRow[]> =>
  resultRows(await tx.execute(orderedCategoryLinkQuery(where)));

type CategoryLinkColumn = "categoryId" | "listingId";

const linkWhere = (
  column: CategoryLinkColumn,
  id: number,
): { categoryId: number } | { listingId: number } =>
  column === "categoryId" ? { categoryId: id } : { listingId: id };

/** One direction of ordered ids through `category_listings`, batched over
 *  many keys. Every requested id is present in the map, empty when unlinked. */
const orderedLinkIdsByKeys =
  (key: CategoryLinkColumn, value: CategoryLinkColumn) =>
  async (ids: readonly number[]): Promise<Map<number, number[]>> => {
    if (ids.length === 0) return new Map();
    const rows = await readRows(
      orderedCategoryLinkQuery((row) => [among(row[key], ids)]),
    );
    const byKey = Map.groupBy(rows, (row) => row[key]);
    return new Map(
      ids.map((id) => [id, (byKey.get(id) ?? []).map((row) => row[value])]),
    );
  };

/** One direction of ordered ids through `category_listings` for a single id. */
const orderedLinkIds =
  (byKeys: (ids: readonly number[]) => Promise<Map<number, number[]>>) =>
  async (id: number): Promise<number[]> =>
    requiredMapValue(await byKeys([id]), id);

/** The ordered category ids of each listed listing, keyed by listing id. */
export const getCategoryIdsByListings = orderedLinkIdsByKeys(
  "listingId",
  "categoryId",
);

/** The ordered listing ids of each listed category, keyed by category id. */
export const getCategoryListingIdsByCategories = orderedLinkIdsByKeys(
  "categoryId",
  "listingId",
);

/** The ordered category ids of one listing. */
export const getCategoryIdsForListing = orderedLinkIds(
  getCategoryIdsByListings,
);

/** The ordered listing ids of one category. */
export const getCategoryListingIds = orderedLinkIds(
  getCategoryListingIdsByCategories,
);

/** How many listings each category holds. A category with no links is absent
 *  from the map. */
export const getCategoryListingCounts = async (): Promise<
  Map<number, number>
> =>
  new Map(
    (
      await queryAll<{ category_id: number; listing_count: number }>(
        sql`SELECT ${sqlName("category_id")} AS category_id, COUNT(*) AS listing_count FROM ${sqlName("category_listings")} GROUP BY ${sqlName("category_id")}`,
      )
    ).map((row) => [Number(row.category_id), Number(row.listing_count)]),
  );

/** The highest stored sort order for each listed category on `tx`. */
const maxSortOrderByCategoryTx = async (
  tx: TxScope,
  categoryIds: readonly number[],
): Promise<Map<number, number>> => {
  const result = await tx.execute(
    sql`SELECT ${sqlName("category_id")} AS category_id, MAX(${sqlName("sort_order")}) AS max_order FROM ${sqlName("category_listings")} WHERE ${sqlName("category_id")} IN (${sqlList(categoryIds)}) GROUP BY ${sqlName("category_id")}`,
  );
  return new Map(
    result.rows.map((row) => [Number(row.category_id), Number(row.max_order)]),
  );
};

/** Build one side's transactional link sync over `category_listings`: keep
 *  existing links intact, remove dropped ids, and append rows built by
 *  `buildAdded`. */
const categoryLinkSyncer =
  (
    keyColumn: CategoryLinkColumn,
    valueColumn: CategoryLinkColumn,
    buildAdded: (
      tx: TxScope,
      keyId: number,
      added: number[],
      current: readonly CategoryListingRow[],
    ) => Promise<NewValues<"category_listings">[]>,
  ) =>
  async (
    tx: TxScope,
    keyId: number,
    nextIds: readonly number[],
  ): Promise<void> => {
    const current = await categoryListingRowsTx(
      linkWhere(keyColumn, keyId),
      tx,
    );
    const { added, removed } = membershipDiff(
      new Set(current.map((row) => row[valueColumn])),
      new Set(nextIds),
    );
    if (removed.length === 0 && added.length === 0) return;
    const rowsToInsert =
      added.length === 0 ? [] : await buildAdded(tx, keyId, added, current);
    await tx.batch([
      ...(removed.length === 0
        ? []
        : [
            deleteFrom(tables.category_listings).where((row) => [
              equal(row[keyColumn], keyId),
              among(row[valueColumn], removed),
            ]),
          ]),
      ...insertingAll(tables.category_listings, rowsToInsert),
    ]);
  };

/** Replace one category's listing links in this transaction. A link that
 *  stays keeps its order. A new link joins after the current links, in
 *  submitted order. */
const setCategoryListingsTx = categoryLinkSyncer(
  "categoryId",
  "listingId",
  (_tx, categoryId, added, current) => {
    const nextOrder =
      current.reduce((highest, link) => Math.max(highest, link.sortOrder), -1) +
      1;
    return Promise.resolve(
      added.map((listingId, index) => ({
        categoryId,
        listingId,
        sortOrder: nextOrder + index,
      })),
    );
  },
);

/** Replace one listing's category links inside the listing write's
 *  transaction. Existing links keep their per-category sort order, and newly
 *  added categories append after their current highest order. */
export const setListingCategoriesTx = categoryLinkSyncer(
  "listingId",
  "categoryId",
  async (tx, listingId, added) => {
    const maxByCategory = await maxSortOrderByCategoryTx(tx, added);
    return added.map((categoryId) => ({
      categoryId,
      listingId,
      sortOrder: (maxByCategory.get(categoryId) ?? -1) + 1,
    }));
  },
);

/** Check parent placement and submitted listing ids before writing. */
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
  if (input.listingIds !== undefined) {
    await setCategoryListingsTx(tx, saved.value.id, input.listingIds);
  }
  return saved;
});

/** Delete one category atomically when it holds no child categories. Listings
 *  stay, and their category links leave. */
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
      deleteFrom(tables.categories).where({ id }),
    ]);
    return okResult(null);
  });

/**
 * Categories table operations.
 *
 * A category has a sealed slug, name, and description, a nullable parent, and
 * an order among its siblings. The category_listings table links listings to
 * categories in a per-category order.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { executeBatch, queryAll, type TxScope } from "#db/client.ts";
import { readExists, readRows } from "#db/read.ts";
import { allRowsById } from "#db/record-table.ts";
import { equal, notEqual } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlName, sqlRows } from "#db/sql.ts";
import { sluggedRowCache } from "#db/table-cache.ts";
import { missingIdsInTableTx, refuseTheWriteOn } from "#db/transaction.ts";
import { deleteFrom } from "#db/write.ts";
import { mapById } from "#fp";
import { t } from "#i18n";
import type { ListingCategoryAssignment } from "#shared/records/listing-fields.ts";
import type { Category } from "#types";

/** Every category, keyed by id and by slug index. */
export const categories = sluggedRowCache(tables.categories, () =>
  allRowsById(tables.categories),
);

/** Every category. */
export const getAllCategories = (): Promise<Category[]> => categories.getAll();

/** Every category while the feature is on, else none. The public discovery
 *  pages use this so the feature switch also gates the read. */
export const getEnabledCategories = (enabled: boolean): Promise<Category[]> =>
  enabled ? getAllCategories() : Promise.resolve([]);

/** Read one category by id, or null when missing. */
export const getCategoryById = categories.getById;

/** Read one category by its blind-index slug, or null when missing. */
export const getCategoryBySlugIndex = categories.getByKey;

/** Read one category by its public slug. */
export const getCategoryBySlug = async (
  slug: string,
): Promise<Category | null> => getCategoryBySlugIndex(await hmacHash(slug));

/** Whether a category slug is already in use. The edited row keeps its own
 *  slug. */
export const isCategorySlugTaken = async (
  slug: string,
  excludeId?: number,
): Promise<boolean> => {
  const slugIndex = await hmacHash(slug);
  return readExists(
    from(tables.categories).where((category) =>
      excludeId === undefined
        ? equal(category.slugIndex, slugIndex)
        : [
            equal(category.slugIndex, slugIndex),
            notEqual(category.id, excludeId),
          ],
    ),
  );
};

/** Whether the category has at least one child category. */
export const categoryHasChildren = (id: number): Promise<boolean> =>
  readExists(from(tables.categories).where({ parentCategoryId: id }));

/** The category delete: remove its listing links and the row itself. Listings
 *  stay. */
export const deleteCategory = async (id: number): Promise<void> =>
  executeBatch([
    deleteFrom(tables.category_listings).where({ categoryId: id }),
    deleteFrom(tables.categories).where({ id }),
  ]);

/** One listing link, with the listing it names. */
export type CategoryListingLink = ListingCategoryAssignment & {
  listingId: number;
};

/** The ordered listing links of one category or one listing. */
const categoryListingRows = async (
  where: { categoryId: number } | { listingId: number },
): Promise<CategoryListingLink[]> =>
  (
    await readRows(
      from(tables.category_listings)
        .where(where)
        .sortedBy("sortOrder", "categoryId", "listingId")
        .pick("categoryId", "listingId", "sortOrder"),
    )
  ).map((row) => ({
    categoryId: row.categoryId,
    listingId: row.listingId,
    sortOrder: row.sortOrder,
  }));

/** The ordered category links of one listing. */
export const getCategoryAssignmentsForListing = async (
  listingId: number,
): Promise<ListingCategoryAssignment[]> =>
  (await categoryListingRows({ listingId })).map(
    ({ categoryId, sortOrder }) => ({
      categoryId,
      sortOrder,
    }),
  );

/** The ordered listing links of one category. */
export const getCategoryListingRows = (
  categoryId: number,
): Promise<CategoryListingLink[]> => categoryListingRows({ categoryId });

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

/** The INSERT that stores one batch of category listing links. */
const categoryListingInsert = (
  rows: readonly {
    categoryId: number;
    listingId: number;
    sortOrder: number;
  }[],
): SqlStatement =>
  sql`INSERT INTO ${sqlName("category_listings")} (${sqlName("category_id")}, ${sqlName("listing_id")}, ${sqlName("sort_order")}) VALUES ${sqlRows(
    rows.map((row) => [row.categoryId, row.listingId, row.sortOrder]),
  )}`;

/** Replace one category's listing links in this transaction. A link that
 *  stays keeps its order. A new link joins after the current links, in
 *  submitted order. */
export const setCategoryListingsTx = async (
  tx: TxScope,
  categoryId: number,
  listingIds: readonly number[],
): Promise<void> => {
  const missing = await missingIdsInTableTx(tx, "listings", listingIds);
  refuseTheWriteOn(
    missing.length === 0 ? null : t("categories.listings_bad_choice"),
  );
  const result = await tx.execute(
    sql`SELECT ${sqlName("category_id")} AS category_id, ${sqlName("listing_id")} AS listing_id, ${sqlName("sort_order")} AS sort_order FROM ${sqlName("category_listings")} WHERE ${sqlName("category_id")} = ${categoryId} ORDER BY ${sqlName("sort_order")}, ${sqlName("listing_id")}`,
  );
  const current: CategoryListingLink[] = result.rows.map((row) => ({
    categoryId: Number(row.category_id),
    listingId: Number(row.listing_id),
    sortOrder: Number(row.sort_order),
  }));
  const currentIds = new Set(current.map((link) => link.listingId));
  const selected = new Set(listingIds);
  const nextOrder =
    current.reduce((highest, link) => Math.max(highest, link.sortOrder), -1) +
    1;
  const links = [
    ...current.filter((link) => selected.has(link.listingId)),
    ...[...selected]
      .filter((listingId) => !currentIds.has(listingId))
      .map((listingId, index) => ({
        categoryId,
        listingId,
        sortOrder: nextOrder + index,
      })),
  ];
  await tx.batch([
    deleteFrom(tables.category_listings).where({ categoryId }),
    ...(links.length === 0 ? [] : [categoryListingInsert(links)]),
  ]);
};

/** Replace one listing's category links with this ordered set. Runs inside the
 *  listing write's transaction. */
export const setListingCategoriesTx = async (
  tx: TxScope,
  listingId: number,
  assignments: readonly ListingCategoryAssignment[],
): Promise<void> => {
  const uniqueByCategory = new Map(
    assignments.map((assignment) => [assignment.categoryId, assignment]),
  );
  const values = [...uniqueByCategory.values()];
  await tx.batch([
    deleteFrom(tables.category_listings).where({ listingId }),
    ...(values.length === 0
      ? []
      : [
          categoryListingInsert(
            values.map((assignment) => ({
              categoryId: assignment.categoryId,
              listingId,
              sortOrder: assignment.sortOrder,
            })),
          ),
        ]),
  ]);
};

/** The parent links through an open transaction. */
const parentLinksInTx = async (
  tx: TxScope,
): Promise<{ id: number; parentCategoryId: number | null }[]> => {
  const result = await tx.execute(
    sql`SELECT ${sqlName("id")} AS id, ${sqlName("parent_category_id")} AS parent_category_id FROM ${sqlName("categories")}`,
  );
  return result.rows.map((row) => ({
    id: Number(row.id),
    parentCategoryId:
      row.parent_category_id === null ? null : Number(row.parent_category_id),
  }));
};

/** The category parent links, read in one query. */
export const categoryParentLinks = async (
  tx?: TxScope,
): Promise<Map<number, number | null>> => {
  const rows =
    tx === undefined
      ? await readRows(from(tables.categories).pick("id", "parentCategoryId"))
      : await parentLinksInTx(tx);
  return mapById(
    (row: { id: number; parentCategoryId: number | null }) =>
      row.parentCategoryId,
  )(rows);
};

/** Whether placing `id` under `parentId` can make a cycle. */
export const wouldCycle = (
  parentLinks: ReadonlyMap<number, number | null>,
  move: { id: number; parentId: number },
): boolean => {
  const walk = (current: number | null, seen: ReadonlySet<number>): boolean =>
    current === null
      ? false
      : current === move.id || seen.has(current)
        ? true
        : walk(parentLinks.get(current) ?? null, new Set([...seen, current]));
  return walk(move.parentId, new Set());
};

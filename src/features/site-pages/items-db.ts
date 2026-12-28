/**
 * `site_page_items` edge operations — the ordered membership of listings,
 * groups, and sub-pages inside a page. Edges carry no encrypted data, so
 * reads are cheap. The whole set feeds the public nav's forest.
 *
 * Pages have a single-parent invariant with no DB constraint because the
 * schema cannot express a partial-unique index. {@link addPageItem} runs the
 * existence check, order computation, and insert in **one write transaction**.
 * Two concurrent adds of the same page cannot both slip through.
 */

import { targetRowsRemoval } from "#db/child-rows.ts";
import {
  execute,
  executeBatch,
  queryAll,
  resultRows,
  type TxScope,
  useTransaction,
} from "#db/client.ts";
import { cachedReadPart, type PagePart, pageRows } from "#db/fill-together.ts";
import { clearItemLinkStatements } from "#db/item-link-cleanup.ts";
import { defineOrderedCollection } from "#db/ordered-collection.ts";
import { existsOn } from "#db/record-table.ts";
import {
  type Condition,
  hasIdsToRead,
  type IdFilter,
  idFilterSql,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  typedSql,
} from "#db/sql.ts";
import { deleteFrom, insertInto } from "#db/write.ts";
import { registerTableInvalidation } from "#shared/cache-registry.ts";
import { requestCache } from "#shared/request-cache.ts";
import type { SitePageItem, SitePageItemType } from "#types";
import { pageParentMapFromEdges, wouldCreateCycle } from "./core.ts";
import { existingSitePageIdsStatement } from "./db.ts";
import { type SitePageItemTarget, sitePageItemTargets } from "./target.ts";

const SELECT_COLS = sql`page_id AS pageId, item_type AS itemType, item_id AS itemId,
  sort_order AS sortOrder`;

/** One item on one page — the composite key the edge table is unique on. */
const itemOnPage = (pageId: number, target: SitePageItemTarget): Condition[] =>
  sitePageItemTargets.whereAlso(target, "page_id", pageId);

export const pageHasItem = (
  tx: TxScope,
  pageId: number,
  target: SitePageItemTarget,
): Promise<boolean> =>
  existsOn(
    tx,
    from(tables.site_page_items).where(() => itemOnPage(pageId, target)),
  );

/**
 * Build the statement that clears every edge pointing at one listing, group,
 * or page. Callers fold it into that record's delete batch so cleanup is
 * atomic with the row delete and leaves no dangling nav entry.
 */
export const clearItemEdgesStatement = targetRowsRemoval(
  tables.site_page_items,
  sitePageItemTargets,
);

export const sitePageItemOrder = defineOrderedCollection({
  key: ["item_type", "item_id"] as const,
  scope: "page_id",
  table: "site_page_items",
});

const allItemsStatement: SqlStatement = sql`SELECT ${SELECT_COLS} FROM site_page_items ORDER BY page_id ASC, sort_order ASC, item_id ASC`;

// Request-scoped: one query per request feeds the whole nav forest, fresh next
// request, and cleared on any write to site_page_items.
const itemsCache = requestCache(() =>
  queryAll<SitePageItem>(allItemsStatement),
);
registerTableInvalidation(["site_page_items"], itemsCache.invalidate);

/** Every edge, ordered — the single read the public nav's forest is built from. */
export const getAllPageItems = (): Promise<SitePageItem[]> =>
  itemsCache.getAll();

/** Parent page edges pointing to the given child page ids. */
export const pageParentEdgePart = (ids: IdFilter): PagePart<SitePageItem[]> =>
  pageRows(
    hasIdsToRead(ids)
      ? typedSql<RowsStatement<SitePageItem>>(
          sql`SELECT ${SELECT_COLS} FROM site_page_items WHERE item_type = 'page' AND item_id IN (${idFilterSql(ids)})`,
        )
      : null,
  );

/** The same read, as a page part the nav can batch with its other reads. */
export const allPageItemsPart = (): PagePart<SitePageItem[]> =>
  cachedReadPart(allItemsStatement, itemsCache);

/** Invalidate the edge cache (writes do this automatically). */
export const invalidatePageItemsCache = (): void => itemsCache.invalidate();

/** The items of one page, ordered (includes `page_id` so rows are full
 * {@link SitePageItem}s the core can consume). */
export const getItemsForPage = (pageId: number): Promise<SitePageItem[]> =>
  queryAll<SitePageItem>(
    sql`SELECT ${SELECT_COLS} FROM site_page_items WHERE page_id = ${pageId} ORDER BY sort_order ASC, item_id ASC`,
  );

/** The page and the item that one page-item change names. */
type PageItem = [pageId: number, itemType: SitePageItemType, itemId: number];

type PageItemChange<T> = (
  ...args: [...PageItem, transaction?: TxScope]
) => Promise<T>;

type PageItemChangeInTransaction<T> = (
  transaction: TxScope,
  ...item: PageItem
) => Promise<T>;

/** Give a page-item change the caller's transaction, or open its own. A simple
 * change can provide a one-statement direct path to avoid opening an interactive
 * transaction when called by itself. */
const pageItemChange =
  <T>(
    change: PageItemChangeInTransaction<T>,
    direct?: (...item: PageItem) => Promise<T>,
  ): PageItemChange<T> =>
  (pageId, itemType, itemId, transaction) =>
    transaction === undefined && direct
      ? direct(pageId, itemType, itemId)
      : useTransaction(transaction, (tx) =>
          change(tx, pageId, itemType, itemId),
        );

/**
 * Add an item to a page, or report a conflict. Existence checks, tree checks,
 * and the insert run in **one write transaction**. Concurrent adds serialise
 * on the write lock and cannot create a duplicate edge or second parent. The
 * loser sees the row already there. Returns `false` when the edge exists, the
 * page is nested elsewhere, or nesting closes a cycle. Returns `true` when
 * created. New rows get `sort_order = MAX(page's orders) + 1` (0 first).
 */
const addPageItemInTransaction: PageItemChangeInTransaction<boolean> = async (
  tx,
  pageId: number,
  itemType: SitePageItemType,
  itemId: number,
): Promise<boolean> => {
  // Check existence inside the SAME transaction for only the ids at hand. The
  // host page (and child page for page items) must still exist so a stale add
  // racing a delete cannot insert a dangling edge.
  const requiredIds = [
    ...new Set([pageId, ...(itemType === "page" ? [itemId] : [])]),
  ];
  const pageRows = resultRows<{ id: number }>(
    await tx.execute(existingSitePageIdsStatement(requiredIds)),
  );
  if (pageRows.length !== requiredIds.length) return false;
  const target = sitePageItemTargets.of(itemType)(itemId);
  if (await pageHasItem(tx, pageId, target)) return false;
  if (itemType === "page") {
    // Read all page edges once and enforce both page invariants against the
    // same in-transaction snapshot, before inserting.
    const pageEdges = resultRows<SitePageItem>(
      await tx.execute(
        sql`SELECT ${SELECT_COLS} FROM site_page_items WHERE item_type = 'page'`,
      ),
    );
    // Single-parent: the page must not already be nested elsewhere.
    if (pageEdges.some((e) => e.itemId === itemId)) return false;
    // Acyclic: nesting it here must not close a loop (self or ancestor).
    // The walk needs only the child → parent edge map — never a page row.
    const parentByChild = pageParentMapFromEdges(pageEdges);
    if (wouldCreateCycle({ parentByChild }, pageId, itemId)) {
      return false;
    }
  }
  const next = await sitePageItemOrder.next({
    scope: pageId,
    transaction: tx,
  });
  await tx.execute(
    insertInto(tables.site_page_items, {
      itemId,
      itemType,
      pageId,
      sortOrder: next,
    }),
  );
  return true;
};

export const addPageItem: PageItemChange<boolean> = pageItemChange(
  addPageItemInTransaction,
);

const itemDeleteStatement = (
  pageId: number,
  itemType: SitePageItemType,
  itemId: number,
): SqlStatement =>
  deleteFrom(tables.site_page_items).where(() =>
    itemOnPage(pageId, sitePageItemTargets.of(itemType)(itemId)),
  );

const runItemDelete = async (
  run: (statement: SqlStatement) => Promise<unknown>,
  pageId: number,
  itemType: SitePageItemType,
  itemId: number,
): Promise<void> => {
  await run(itemDeleteStatement(pageId, itemType, itemId));
};

/** Remove one item from a page (by its composite key). */
export const removePageItem: PageItemChange<void> = pageItemChange(
  (transaction, ...args) =>
    runItemDelete((statement) => transaction.execute(statement), ...args),
  (...args) => runItemDelete((statement) => execute(statement), ...args),
);

/**
 * Delete a page and every edge touching it in one batch (single implicit
 * transaction). This removes its items, edges naming it as a child `page`, and
 * image links. Partial failure never leaves a dangling edge or image use.
 * Former children become roots. Images stay in the library and only their
 * uses are pruned, matching listing, group, and news deletion.
 */
export const deleteSitePageWithEdges = (pageId: number): Promise<void> =>
  executeBatch([
    deleteFrom(tables.site_page_items).where({ pageId }),
    clearItemEdgesStatement(sitePageItemTargets.of("page")(pageId)),
    ...clearItemLinkStatements("page", pageId),
    deleteFrom(tables.site_pages).where({ id: pageId }),
  ]);

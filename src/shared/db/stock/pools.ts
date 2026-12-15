/**
 * Stock pools (`stock_pools`) and pool-to-listing links (`stock_pool_listings`).
 *
 * A pool groups interchangeable items so listings and future-day forecasts
 * reason about aggregate pool supply alongside individual serialized units.
 */

import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { type Condition, inQuery, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import type { LinkOptionChoice } from "#db/stock/link-writes.ts";
import {
  listingLinkResource,
  stockItemsWithLocationsQuery,
} from "#db/stock/listing-links.ts";
import {
  findStockRow,
  keyedSave,
  writtenRowOn,
} from "#db/stock/revision-writes.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { deleteFrom } from "#db/write.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import type { StockPoolFieldsInput } from "#shared/stock/fields.ts";
import { attachableListingChoicesFor } from "#shared/stock/item-listings.ts";
import {
  attachPoolListingRefusalOrNull,
  groupItemsByPool,
  type PoolSupplyCounts,
  type PoolSupplyItem,
  poolSupplyCounts,
  type StockPoolDeleteFailure,
  type StockPoolSaveFailure,
} from "#shared/stock/pools.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

const table = tables.stock_pools;
const linksTable = tables.stock_pool_listings;

/** Transactional read, attach, update, and detach surface for `stock_pool_listings`. */
export const poolListingLinks = listingLinkResource.stock_pool_listings({
  checkAttach: (_pool, alreadyAttached) =>
    attachPoolListingRefusalOrNull({ alreadyAttached }),
  parentQuery: (id) => from(table).where({ id }).pick("id", "name"),
  parentTable: table,
});

export type StockPool = DecodedRowOf<"stock_pools">;
export type { StockPoolFieldsInput };
export type StockPoolListing = DecodedRowOf<"stock_pool_listings">;

const allRows = requestCachedTable(table, "id");

/** Every stock pool in id order. */
export const getAllStockPools = (): Promise<StockPool[]> => allRows.getAll();

/** One stock pool row with member, usable, and out-of-service counts.
 *  @unread-fields dynamic-read: counts read by propertyColumns. */
export type StockPoolListRow = StockPool &
  PoolSupplyCounts & {
    readonly memberCount: number;
  };

const POOL_SUPPLY_ITEMS = from(tables.stock_items).pick(
  "poolId",
  "quantity",
  "status",
  "trackingMode",
);

/** Every stock pool with live member and supply counts in one batch. */
export const getStockPoolListRows = async (): Promise<StockPoolListRow[]> => {
  const [pools, items] = await readBatchPrimary([
    from(table).sortedBy("id").everyColumn(),
    POOL_SUPPLY_ITEMS,
  ]);
  const byPool = groupItemsByPool(items);
  return pools.map((pool) => {
    const members = byPool.get(pool.id) ?? [];
    return {
      ...pool,
      memberCount: members.length,
      ...poolSupplyCounts(members),
    };
  });
};

/** Narrow pool id + name choices for pickers and overview queries. */
export const stockPoolChoicesQuery = () =>
  from(table).sortedBy("id").pick("id", "name");

/** One stock pool by id, or null when missing. */
export const getStockPool = findStockRow(table);

const saveByName = keyedSave(table, "nameIndex", "name_taken");

const savePool = (
  id: number | null,
  input: StockPoolFieldsInput,
  transaction?: TxScope,
): Promise<Result<StockPool, StockPoolSaveFailure>> =>
  saveByName(
    id,
    { columns: { name: input.name }, key: stockKeyText(input.name) },
    transaction,
  );

/** Create and update writes for `stock_pools` with unique blind-indexed names. */
export const stockPoolWrites = {
  create: (input: StockPoolFieldsInput, transaction?: TxScope) =>
    savePool(null, input, transaction),
  update: (id: number, input: StockPoolFieldsInput, transaction?: TxScope) =>
    savePool(id, input, transaction),
};

/** Delete a stock pool when no items or listing links still reference it. */
export const deleteStockPool = (
  id: number,
): Promise<Result<null, StockPoolDeleteFailure>> =>
  withTransaction(async (tx) => {
    const [found, items, links] = await readBatchOn(tx, [
      from(table).where({ id }).probe(),
      from(tables.stock_items).where({ poolId: id }).probe(),
      from(linksTable).where({ poolId: id }).probe(),
    ]);
    if (found.length === 0) return errorResult("notFound");
    if (items.length > 0 || links.length > 0) return errorResult("pool_in_use");
    await writtenRowOn(tx, deleteFrom(table).where({ id }).returning("id"), id);
    return okResult(null);
  });

/** One member item shown on a stock pool Overview page.
 *  @unread-fields dynamic-read: locationPath is read via stockItemSummaryColumns. */
export type StockPoolItemMember = StockItemCoreFields & {
  readonly locationPath: string;
};

/** One listing linked to a stock pool.
 *  @unread-fields dynamic-read: listingName is read via linkedListingsLinkTable. */
export type StockPoolListingMember = StockPoolListing & {
  readonly listingName: string;
};

/** One pool on the Stock tab of a listing. */
export type ListingPoolMember = StockPoolListing &
  PoolSupplyCounts & {
    readonly poolName: string;
  };

/** Identity, members, and linked listings shown on a stock pool Overview page. */
export type StockPoolOverview = PoolSupplyCounts & {
  readonly attachableListings: readonly LinkOptionChoice[];
  readonly linkedListings: readonly StockPoolListingMember[];
  readonly members: readonly StockPoolItemMember[];
};

/** Read one pool's member items, supply counts, and linked listings in one batch. */
export const stockPoolOverviewData = async (
  poolId: number,
  writable: boolean,
): Promise<StockPoolOverview> => {
  const extra = writable
    ? ([from(tables.listings).sortedBy("id").pick("id", "name")] as const)
    : ([] as const);
  const [members, linkedListings, allListings] = await readBatchPrimary([
    stockItemsWithLocationsQuery(poolId),
    poolListingLinks.withNames(poolId),
    ...extra,
  ]);
  return {
    attachableListings: attachableListingChoicesFor(
      allListings,
      linkedListings,
    ),
    linkedListings,
    members,
    ...poolSupplyCounts(members),
  };
};

/** Query `{ id, name }` for stock pools matching a predicate, sorted by id. */
export const stockPoolsWhere = (
  predicate: (pool: Node<"stock_pools">) => Condition,
) => from(table).where(predicate).sortedBy("id").pick("id", "name");

/** Pool links for one listing (joined with pool name), plus attachable pools. */
export const listingPoolReads = (listingId: number) =>
  [
    from(linksTable, { pool: {} })
      .where({ listingId })
      .sortedBy("poolId")
      .select((link) => ({
        listingId: link.listingId,
        poolId: link.poolId,
        poolName: link.pool.name,
        quantityRequired: link.quantityRequired,
      })),
    stockPoolsWhere((pool) =>
      notInQuery(pool.id, poolListingLinks.linkedParentIds(listingId)),
    ),
    from(tables.stock_items)
      .where((item) =>
        inQuery(item.poolId, poolListingLinks.linkedParentIds(listingId)),
      )
      .pick("poolId", "quantity", "status", "trackingMode"),
  ] as const;

/** Resolve live usable/out-of-service supply counts onto a listing's linked pools. */
export const withPoolSupplyCounts = (
  links: readonly (StockPoolListing & { readonly poolName: string })[],
  items: readonly (PoolSupplyItem & { readonly poolId: number | null })[],
): ListingPoolMember[] => {
  const byPool = groupItemsByPool(items);
  return links.map((link) => ({
    ...link,
    ...poolSupplyCounts(byPool.get(link.poolId) ?? []),
  }));
};

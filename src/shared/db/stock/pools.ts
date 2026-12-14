/**
 * Stock pools (`stock_pools`) and pool-to-listing links (`stock_pool_listings`).
 *
 * A pool groups interchangeable items so listings and future-day forecasts
 * reason about aggregate pool supply alongside individual serialized units.
 */

import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { existsOn } from "#db/record-table.ts";
import { notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import type { LinkOptionChoice } from "#db/stock/link-writes.ts";
import {
  listingLinkResource,
  stockItemsWithLocationsQuery,
} from "#db/stock/listing-links.ts";
import {
  findStockRow,
  firstRowOn,
  keyedSave,
  writtenRowOn,
} from "#db/stock/revision-writes.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { deleteFrom } from "#db/write.ts";
import { sumOf } from "#fp";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import type { StockPoolFieldsInput } from "#shared/stock/fields.ts";
import { attachableListingChoicesFor } from "#shared/stock/item-listings.ts";
import {
  isStockItemOutOfService,
  isStockItemUsable,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  attachPoolListingRefusalOrNull,
  groupItemsByPool,
  type StockPoolDeleteFailure,
  type StockPoolSaveFailure,
} from "#shared/stock/pools.ts";
import {
  STOCK_POOL_ACTIVITY_NAME,
  stockKeyText,
} from "#shared/stock/primitives.ts";

const table = tables.stock_pools;
const linksTable = tables.stock_pool_listings;

/** Transactional read, attach, update, and detach surface for `stock_pool_listings`. */
export const poolListingLinks = listingLinkResource(linksTable, {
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
export type StockPoolListRow = StockPool & {
  readonly memberCount: number;
  readonly outOfServiceCount: number;
  readonly usableCount: number;
};

type PoolSupplyItem = {
  readonly quantity: number;
  readonly status: StockItemStatus;
};

const poolSupplyCounts = (members: readonly PoolSupplyItem[]) => ({
  outOfServiceCount: sumOf((item: PoolSupplyItem) =>
    isStockItemOutOfService(item) ? item.quantity : 0,
  )(members),
  usableCount: sumOf((item: PoolSupplyItem) =>
    isStockItemUsable(item) ? item.quantity : 0,
  )(members),
});

/** Every stock pool with live member and supply counts in one batch. */
export const getStockPoolListRows = async (): Promise<StockPoolListRow[]> => {
  const [pools, items] = await readBatchPrimary([
    from(table).sortedBy("id").everyColumn(),
    from(tables.stock_items).pick("poolId", "quantity", "status"),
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
    const stored = await firstRowOn(
      tx,
      from(table).where({ id }).pick("id", "name"),
    );
    if (stored === undefined) return errorResult("notFound");
    const [hasItems, hasLinks] = await Promise.all([
      existsOn(tx, from(tables.stock_items).where({ poolId: id })),
      existsOn(tx, from(linksTable).where({ poolId: id })),
    ]);
    if (hasItems || hasLinks) return errorResult("pool_in_use");
    await writtenRowOn(tx, deleteFrom(table).where({ id }).returning("id"), id);
    await logNameActivity(STOCK_POOL_ACTIVITY_NAME)(stored.name, "deleted", tx);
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

/** One pool linked to a listing on `/admin/listing/:id/stock`.
 *  @unread-fields dynamic-read: supply counts rendered via propertyColumns. */
export type ListingPoolMember = StockPoolListing & {
  readonly outOfServiceCount: number;
  readonly poolName: string;
  readonly usableCount: number;
};

/** Identity, members, and linked listings shown on a stock pool Overview page. */
export type StockPoolOverview = {
  readonly attachableListings: readonly LinkOptionChoice[];
  readonly linkedListings: readonly StockPoolListingMember[];
  readonly members: readonly StockPoolItemMember[];
  readonly outOfServiceCount: number;
  readonly usableCount: number;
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
    from(table)
      .where((pool) =>
        notInQuery(pool.id, poolListingLinks.linkedParentIds(listingId)),
      )
      .sortedBy("id")
      .pick("id", "name"),
    from(tables.stock_items).pick("poolId", "quantity", "status"),
  ] as const;

/** Resolve live usable/out-of-service supply counts onto a listing's linked pools. */
export const withPoolSupplyCounts = (
  links: readonly {
    readonly listingId: number;
    readonly poolId: number;
    readonly poolName: string;
    readonly quantityRequired: number;
  }[],
  items: readonly (PoolSupplyItem & { readonly poolId: number | null })[],
): ListingPoolMember[] => {
  const byPool = groupItemsByPool(items);
  return links.map((link) => ({
    ...link,
    ...poolSupplyCounts(byPool.get(link.poolId) ?? []),
  }));
};

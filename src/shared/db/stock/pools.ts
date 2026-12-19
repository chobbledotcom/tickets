/** Pool records and the stock that each member contributes. */

import { saveWritePair } from "#db/blind-index-writes.ts";
import type { TxScope } from "#db/client.ts";
import { readBatchOn, readBatchPrimary, readExists } from "#db/read.ts";
import { allRowsById, recordsOf } from "#db/record-table.ts";
import { inQuery, notEqual, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { stockHeld } from "#db/stock/attribute-snapshot.ts";
import {
  itemAtLocation,
  type StockItemSummary,
} from "#db/stock/item-choices.ts";
import type { LinkOptionChoice } from "#db/stock/link-writes.ts";
import {
  itemsAtLocations,
  listingChoicesQuery,
  listingLinkResource,
  stockPoolsWhere,
} from "#db/stock/listing-links.ts";
import { keyedSave, writtenRowOn } from "#db/stock/revision-writes.ts";
import { deleteFrom } from "#db/write.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import type { StockPoolFieldsInput } from "#shared/stock/fields.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  attachableListingChoicesFor,
  type NamedListingLink,
} from "#shared/stock/item-listings.ts";
import {
  groupItemsByPool,
  type PoolSupplyCounts,
  type PoolSupplyItem,
  poolSupplyCounts,
} from "#shared/stock/pools.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

const table = tables.stock_pools;
const rows = recordsOf(table);
const linksTable = tables.stock_pool_listings;
const membersOf = (poolId: number) =>
  from(tables.stock_items).where({ poolId });

/** Transactional read, attach, update, and detach surface for `stock_pool_listings`. */
export const poolListingLinks = listingLinkResource.stock_pool_listings({
  checkAttach: (_pool, alreadyAttached) =>
    alreadyAttached ? "listing_already_attached" : null,
  parentQuery: (id) => from(table).where({ id }).pick("id", "name"),
  parentTable: table,
});

export type StockPool = DecodedRowOf<"stock_pools">;
type StockPoolListing = DecodedRowOf<"stock_pool_listings">;
export const getAllStockPools = () => allRowsById(table);
export const getStockPool = (id: number) => rows.find(id);
export const hasPoolMembers = (id: number) => readExists(membersOf(id));

const saveByName = keyedSave(table, "nameIndex", "name_taken");

export const stockPoolWrites = saveWritePair(
  (tx, id, { name }: StockPoolFieldsInput) =>
    saveByName(id, { columns: { name }, key: stockKeyText(name) }, tx),
);

/** Compare the exact name and check every member and listing link under the
 *  same write lock. */
export const deleteStockPool = async (
  tx: TxScope,
  id: number,
  confirmedName: unknown,
): Promise<Result<StockPool, "name_mismatch" | "notFound" | "pool_in_use">> => {
  const [[pool], members, links] = await readBatchOn(tx, [
    rows.byId(id).everyColumn(),
    membersOf(id).probe(),
    from(linksTable).where({ poolId: id }).probe(),
  ]);
  if (!pool) return errorResult("notFound");
  if (pool.name !== confirmedName) return errorResult("name_mismatch");
  if (members.length > 0 || links.length > 0) return errorResult("pool_in_use");
  await writtenRowOn(tx, deleteFrom(table).where({ id }).returning("id"), id);
  return okResult(pool);
};

export type StockPoolTotals = PoolSupplyCounts & {
  readonly memberCount: number;
};
export type StockPoolListRow = StockPool & StockPoolTotals;

/** The list needs no item names, codes or locations. */
export const getStockPoolListRows = async (): Promise<StockPoolListRow[]> => {
  const [pools, items] = await readBatchPrimary([
    from(table).sortedBy("id").everyColumn(),
    from(tables.stock_items)
      .where((item) => notEqual(item.poolId, null))
      .pick("poolId", "quantity", "status", "trackingMode"),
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

/** One member item shown on a stock pool Overview page. */
export type StockPoolItemMember = StockItemSummary &
  Pick<StockItemCoreFields, "trackingMode">;

/** One listing linked to a stock pool. */
export type StockPoolListingMember = StockPoolListing & NamedListingLink;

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

/** A hold affects the status label but does not remove supply from a pool. */
export const stockPoolOverviewData = async (
  poolId: number,
  writable: boolean,
): Promise<StockPoolOverview> => {
  const extra = writable ? ([listingChoicesQuery()] as const) : ([] as const);
  const [members, linkedListings, allListings] = await readBatchPrimary([
    itemsAtLocations()
      .where({ poolId })
      .sortedBy("id")
      .select((item) => ({
        ...itemAtLocation(item),
        held: stockHeld("stock_item", item.id),
        quantity: item.quantity,
        status: item.status,
        trackingMode: item.trackingMode,
      })),
    poolListingLinks.withNames(poolId),
    ...extra,
  ]);
  return {
    attachableListings: attachableListingChoicesFor(
      allListings,
      linkedListings,
    ),
    linkedListings,
    members: members.map(({ held, status, ...item }) => ({
      ...item,
      status: effectiveStockStatus(status, Boolean(held)),
    })),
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

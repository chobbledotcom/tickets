/** Pool records and the stock that each member contributes. */

import { saveWritePair } from "#db/blind-index-writes.ts";
import type { TxScope } from "#db/client.ts";
import {
  combinePageParts,
  type PagePart,
  pageExists,
  primaryPageRows,
  readPart,
} from "#db/fill-together.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { or } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { deleteFrom } from "#db/write.ts";
import { okResult, type Result, refuse } from "#shared/result.ts";
import type { StockPoolFieldsInput } from "#shared/stock/fields.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  type PoolSupplyCounts,
  poolSupplyCounts,
  type StockPoolRow,
} from "#shared/stock/pools.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";
import { stockHeld } from "./attribute-snapshot.ts";
import {
  itemAtLocation,
  listingChoices,
  listingChoicesQuery,
  locatedItems,
  type StockItemSummary,
  stockPoolsPart,
} from "./item-choices.ts";
import type { LinkOptionChoice } from "./link-writes.ts";
import {
  poolListingsQuery,
  poolSupplyQuery,
  type StockPoolListingMember,
  totalsByPool,
} from "./pool-listings.ts";
import { keyedSave, writtenRowOn } from "./revision-writes.ts";

const table = tables.stock_pools;
const rows = recordsOf(table);
const usedPool = (poolId: number) =>
  rows
    .byId(poolId)
    .where(() =>
      or(
        from(tables.stock_items).where({ poolId }).exists(),
        from(tables.stock_pool_listings).where({ poolId }).exists(),
      ),
    );

export type StockPool = DecodedRowOf<"stock_pools">;
export const stockPoolPart = rows.onePart;
export const poolInUsePart = (id: number): PagePart<boolean> =>
  pageExists(usedPool(id).probe());

const saveByName = keyedSave(table, "nameIndex", "name_taken");

export const stockPoolWrites = saveWritePair(
  (tx, id, { name }: StockPoolFieldsInput) =>
    saveByName(id, { columns: { name }, key: stockKeyText(name) }, tx),
);

/** Check the current name, members and links under the same write lock. */
export const deleteStockPool = async (
  tx: TxScope,
  id: number,
  confirmedName: unknown,
): Promise<Result<StockPool, "name_mismatch" | "notFound" | "pool_in_use">> => {
  const [[pool], usage] = await readBatchOn(tx, [
    rows.byId(id).everyColumn(),
    usedPool(id).probe(),
  ]);
  if (!pool) return refuse("notFound");
  if (pool.name !== confirmedName) return refuse("name_mismatch");
  if (usage.length > 0) return refuse("pool_in_use");
  await writtenRowOn(tx, deleteFrom(table).where({ id }).returning("id"), id);
  return okResult(pool);
};

export type StockPoolTotals = PoolSupplyCounts & {
  readonly memberCount: number;
};
export type StockPoolListRow = StockPoolRow & StockPoolTotals;

/** The list needs no item names, codes or locations. */
export const stockPoolListRowsPart = () =>
  combinePageParts(
    {
      items: primaryPageRows(poolSupplyQuery()),
      pools: stockPoolsPart(),
    },
    ({ items, pools }) => {
      const totals = totalsByPool(items);
      return pools.map((pool) => ({ ...pool, ...totals(pool.id) }));
    },
  );

/** The list needs no item names, codes or locations. */
export const getStockPoolListRows = (): Promise<StockPoolListRow[]> =>
  readPart(stockPoolListRowsPart());

export type StockPoolOverview = PoolSupplyCounts & {
  readonly attachableListings: readonly LinkOptionChoice[];
  readonly linkedListings: readonly StockPoolListingMember[];
  readonly members: readonly StockItemSummary[];
};

const poolMembersQuery = (poolId: number) =>
  locatedItems.where({ poolId }).select((item) => ({
    ...itemAtLocation(item),
    held: stockHeld("stock_item", item.id),
    quantity: item.quantity,
    status: item.status,
    trackingMode: item.trackingMode,
  }));

/** A hold affects the status label but does not remove supply from a pool. */
export const stockPoolOverviewPart = (
  poolId: number,
  writable: boolean,
): PagePart<StockPoolOverview> =>
  combinePageParts(
    {
      choices: primaryPageRows(writable ? listingChoicesQuery() : null),
      items: primaryPageRows(poolMembersQuery(poolId)),
      linkedListings: primaryPageRows(poolListingsQuery(poolId)),
    },
    ({ choices, items, linkedListings }) => ({
      attachableListings: listingChoices(
        writable ? choices : undefined,
        linkedListings,
      ),
      linkedListings,
      members: items.map(({ held, status, ...item }) => ({
        ...item,
        status: effectiveStockStatus(status, Boolean(held)),
      })),
      ...poolSupplyCounts(items),
    }),
  );

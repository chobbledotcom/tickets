/** Pool records and the stock that each member contributes. */

import { saveWritePair } from "#db/blind-index-writes.ts";
import { queryAllPrimary, type TxScope } from "#db/client.ts";
import { readBatchOn, readBatchPrimary, readExists } from "#db/read.ts";
import { allRowsById, recordsOf } from "#db/record-table.ts";
import { notEqual } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { stockHeld } from "#db/stock/attribute-snapshot.ts";
import {
  itemAtLocation,
  type StockItemSummary,
} from "#db/stock/item-choices.ts";
import { keyedSave, writtenRowOn } from "#db/stock/revision-writes.ts";
import { deleteFrom } from "#db/write.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockPoolFieldsInput } from "#shared/stock/fields.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  type PoolSupplyCounts,
  poolSupplyCounts,
  type StockPoolRow,
} from "#shared/stock/pools.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

const table = tables.stock_pools;
const rows = recordsOf(table);
const membersOf = (poolId: number) =>
  from(tables.stock_items).where({ poolId });

export type StockPool = DecodedRowOf<"stock_pools">;
export const getAllStockPools = () => allRowsById(table);
export const getStockPool = (id: number) => rows.find(id);
export const hasPoolMembers = (id: number) => readExists(membersOf(id));

const saveByName = keyedSave(table, "nameIndex", "name_taken");

export const stockPoolWrites = saveWritePair(
  (tx, id, { name }: StockPoolFieldsInput) =>
    saveByName(id, { columns: { name }, key: stockKeyText(name) }, tx),
);

/** Compare the exact name and check every member under the same write lock. */
export const deleteStockPool = async (
  tx: TxScope,
  id: number,
  confirmedName: unknown,
): Promise<Result<StockPool, "name_mismatch" | "notFound" | "pool_in_use">> => {
  const [[pool], members] = await readBatchOn(tx, [
    rows.byId(id).everyColumn(),
    membersOf(id).probe(),
  ]);
  if (!pool) return errorResult("notFound");
  if (pool.name !== confirmedName) return errorResult("name_mismatch");
  if (members.length > 0) return errorResult("pool_in_use");
  await writtenRowOn(tx, deleteFrom(table).where({ id }).returning("id"), id);
  return okResult(pool);
};

export type StockPoolTotals = PoolSupplyCounts & {
  readonly memberCount: number;
};
export type StockPoolListRow = StockPoolRow & StockPoolTotals;

/** The list needs no item names, codes or locations. */
export const getStockPoolListRows = async (): Promise<StockPoolListRow[]> => {
  const [pools, items] = await readBatchPrimary([
    from(table).sortedBy("id").pick("id", "name"),
    from(tables.stock_items)
      .where((item) => notEqual(item.poolId, null))
      .pick("poolId", "quantity", "status", "trackingMode"),
  ]);
  const byPool = Map.groupBy(items, (item) => item.poolId);
  return pools.map((pool) => {
    const members = byPool.get(pool.id) ?? [];
    return {
      ...pool,
      memberCount: members.length,
      ...poolSupplyCounts(members),
    };
  });
};

export type StockPoolOverview = PoolSupplyCounts & {
  readonly members: readonly StockItemSummary[];
};

/** A hold affects the status label but does not remove supply from a pool. */
export const stockPoolOverviewData = async (
  poolId: number,
): Promise<StockPoolOverview> => {
  const items = await queryAllPrimary(
    from(tables.stock_items, { location: {} })
      .where({ poolId })
      .sortedBy("id")
      .select((item) => ({
        ...itemAtLocation(item),
        held: stockHeld("stock_item", item.id),
        quantity: item.quantity,
        status: item.status,
        trackingMode: item.trackingMode,
      })),
  );
  return {
    members: items.map(({ held, status, ...item }) => ({
      ...item,
      status: effectiveStockStatus(status, Boolean(held)),
    })),
    ...poolSupplyCounts(items),
  };
};

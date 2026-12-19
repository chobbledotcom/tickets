/** Internal shapes shared by stock item writes and deletes. */

import { recordsOf } from "#db/record-table.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import type { stockItemValues } from "#shared/stock/items.ts";

export type StoredItem = Pick<
  DecodedRowOf<"stock_items">,
  "locationId" | "poolId" | "quantity" | "revision" | "status" | "trackingMode"
>;

export type SavedValues = ReturnType<typeof stockItemValues>;

export const poolProbeOf = (poolId: number | null | undefined) =>
  poolId === null || poolId === undefined
    ? ([] as const)
    : ([recordsOf(tables.stock_pools).byId(poolId).probe()] as const);

export const itemHistory = [
  tables.stock_holds,
  tables.stock_allocations,
  tables.stock_movements,
] as const;

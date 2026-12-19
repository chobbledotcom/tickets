// effects: pure
/** A pool counts the stock of its members, not free stock for a date. */

import * as v from "valibot";
import { sumOf } from "#fp";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import {
  isStockItemOutOfService,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import { PositiveWholeNumber } from "#shared/stock/primitives.ts";

export const StockPoolRowSchema = v.object({
  id: PositiveWholeNumber,
  name: v.string(),
});
export type StockPoolRow = v.InferOutput<typeof StockPoolRowSchema>;

export const STOCK_POOL_FAILURE_STATUS = {
  name_mismatch: 400,
  name_taken: 400,
  notFound: 404,
  pool_in_use: 409,
} as const;

/** HTTP status for each stock pool listing link refusal. */
export const STOCK_POOL_LISTING_FAILURE_STATUS = {
  listing_already_attached: 409,
  listing_missing: 400,
  notFound: 404,
} as const;

/** One pool-to-listing link as the admin API returns it. */
export const StockPoolListingRowSchema = v.object({
  listing_id: PositiveWholeNumber,
  pool_id: PositiveWholeNumber,
  quantity_required: PositiveWholeNumber,
});

export type PoolSupplyItem = Pick<
  StockItemCoreFields,
  "quantity" | "status" | "trackingMode"
>;

export type PoolSupplyCounts = {
  readonly outOfServiceCount: number;
  readonly usableCount: number;
};

/** Retired stock contributes to neither count. */
export const poolSupplyCounts = (
  members: readonly PoolSupplyItem[],
): PoolSupplyCounts => ({
  outOfServiceCount: sumOf((item: PoolSupplyItem) =>
    isStockItemOutOfService(item) ? item.quantity : 0,
  )(members),
  usableCount: sumOf((item: PoolSupplyItem) =>
    isStockItemUsable(item) ? item.quantity : 0,
  )(members),
});

/** The null group holds standalone items. */
export const groupItemsByPool = <
  Item extends { readonly poolId: number | null },
>(
  items: readonly Item[],
) => Map.groupBy(items, (item) => item.poolId);

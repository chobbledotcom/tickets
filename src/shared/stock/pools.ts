// effects: pure
/** Rules and wire shapes of stock pools and pool-to-listing links. A stock
 *  pool groups interchangeable items (such as five identical tents) so a
 *  listing can demand a quantity from the pool without naming one serial. */

import * as v from "valibot";
import { sumOf } from "#fp";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import {
  isStockItemOutOfService,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import {
  PositiveWholeNumber,
  StockQuantitySchema,
} from "#shared/stock/primitives.ts";

/** Why a stock pool save writes nothing. */
export type StockPoolSaveFailure = "name_taken" | "notFound";

/** Why a stock pool delete writes nothing. */
export type StockPoolDeleteFailure = "notFound" | "pool_in_use";

export type StockPoolFailure = StockPoolSaveFailure | StockPoolDeleteFailure;

/* jscpd:ignore-start -- static data, not code */
/** HTTP status for each stock pool write refusal. */
export const STOCK_POOL_FAILURE_STATUS = {
  name_taken: 400,
  notFound: 404,
  pool_in_use: 409,
} as const satisfies Record<StockPoolFailure, number>;
/* jscpd:ignore-end */

/** Why a stock pool listing link command writes nothing. */
export type StockPoolListingFailure =
  | "listing_already_attached"
  | "listing_missing"
  | "notFound";

/* jscpd:ignore-start -- static data, not code */
/** HTTP status for each stock pool listing link refusal. */
export const STOCK_POOL_LISTING_FAILURE_STATUS = {
  listing_already_attached: 409,
  listing_missing: 400,
  notFound: 404,
} as const satisfies Record<StockPoolListingFailure, number>;
/* jscpd:ignore-end */

/** One stock pool row as the admin API returns it. */
export const StockPoolRowSchema = v.object({
  id: PositiveWholeNumber,
  name: v.string(),
});
export type StockPoolRow = v.InferOutput<typeof StockPoolRowSchema>;

/** One pool-to-listing link as the admin API returns it. */
export const StockPoolListingRowSchema = v.object({
  listing_id: PositiveWholeNumber,
  pool_id: PositiveWholeNumber,
  quantity_required: StockQuantitySchema,
});

/** Why linking `listing` to `pool` is refused, or null when permitted. */
export const attachPoolListingRefusalOrNull = (facts: {
  readonly alreadyAttached: boolean;
}): StockPoolListingFailure | null =>
  facts.alreadyAttached ? "listing_already_attached" : null;

/** The null group holds standalone items. */
export const groupItemsByPool = <
  Item extends { readonly poolId: number | null },
>(
  items: readonly Item[],
) => Map.groupBy(items, (item) => item.poolId);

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

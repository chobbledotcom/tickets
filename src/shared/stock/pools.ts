// effects: pure
/** A pool counts the stock of its members, not free stock for a date. */

import * as v from "valibot";
import { sumOf } from "#fp";
import type { StockMeasureItem } from "#shared/stock/calculators.ts";
import {
  PositiveWholeNumber,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";

export const StockPoolRowSchema = v.object({
  id: PositiveWholeNumber,
  name: v.string(),
});
export type StockPoolRow = v.InferOutput<typeof StockPoolRowSchema>;

export const STOCK_POOL_FAILURE_STATUS = {
  name_mismatch: 422,
  name_taken: 409,
  notFound: 404,
  pool_in_use: 409,
} as const;

export const STOCK_POOL_LISTING_FAILURE_STATUS = {
  listing_already_attached: 409,
  listing_missing: 422,
  notFound: 404,
} as const;
export type StockPoolListingFailure =
  keyof typeof STOCK_POOL_LISTING_FAILURE_STATUS;

type PoolSupplyItem = Pick<
  StockMeasureItem,
  "quantity" | "status" | "trackingMode"
>;

const isStockItemUsable = ({ status, trackingMode }: PoolSupplyItem): boolean =>
  status === "available" ||
  (trackingMode === UNIT_TRACKING_MODE &&
    (status === "reserved" || status === "checked_out"));

const usable = sumOf((item: PoolSupplyItem) =>
  isStockItemUsable(item) ? item.quantity : 0,
);

const outOfService = sumOf((item: PoolSupplyItem) =>
  item.status === "retired" || isStockItemUsable(item) ? 0 : item.quantity,
);

export type PoolSupplyCounts = {
  readonly outOfServiceCount: number;
  readonly usableCount: number;
};

/** Retired items remain members but contribute to neither total. */
export const poolSupplyCounts = (
  members: readonly PoolSupplyItem[],
): PoolSupplyCounts => ({
  outOfServiceCount: outOfService(members),
  usableCount: usable(members),
});

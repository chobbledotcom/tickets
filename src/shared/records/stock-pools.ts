/** The stock pool record: shared declaration and refusal messages across admin
 *  pages and the JSON API. */

import {
  deleteStockPool,
  getStockPool,
  getStockPoolListRows,
  stockPoolWrites,
} from "#db/stock/pools.ts";
import {
  defineStockEntity,
  stockRefusals,
} from "#shared/records/stock-refusals.ts";
import {
  STOCK_POOL_FAILURE_STATUS,
  STOCK_POOL_LISTING_FAILURE_STATUS,
  type StockPoolListingFailure,
} from "#shared/stock/pools.ts";

/** Refusal messages and HTTP statuses for stock pool listing link writes. */
export const stockPoolListingRefusals = stockRefusals<StockPoolListingFailure>(
  "stock.pool.error",
  STOCK_POOL_LISTING_FAILURE_STATUS,
);

export const stockPoolRecord = defineStockEntity(
  "pool",
  STOCK_POOL_FAILURE_STATUS,
)({
  destroy: deleteStockPool,
  getAll: getStockPoolListRows,
  load: getStockPool,
  writes: stockPoolWrites,
}).record;

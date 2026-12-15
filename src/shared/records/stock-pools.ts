/** The stock pool record: shared declaration and refusal messages across admin
 *  pages and the JSON API. */

import {
  deleteStockPool,
  getStockPool,
  getStockPoolListRows,
  type StockPool,
  type StockPoolListRow,
  stockPoolWrites,
} from "#db/stock/pools.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { stockRefusals } from "#shared/records/stock-refusals.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { sharedResultWrites } from "#shared/rest/record-command.ts";
import type { StockPoolFieldsInput } from "#shared/stock/fields.ts";
import {
  STOCK_POOL_FAILURE_STATUS,
  STOCK_POOL_LISTING_FAILURE_STATUS,
} from "#shared/stock/pools.ts";
import { STOCK_POOL_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const stockPoolRefusals = stockRefusals(
  "stock.pool.error",
  STOCK_POOL_FAILURE_STATUS,
);

/** Refusal messages and HTTP statuses for stock pool listing link writes. */
export const stockPoolListingRefusals = stockRefusals(
  "stock.pool.error",
  STOCK_POOL_LISTING_FAILURE_STATUS,
);

export const stockPoolRecord = defineNamedRowRecord<
  RecordShapeOf<
    StockPool,
    StockPoolFieldsInput,
    StockPool,
    never,
    StockPoolListRow
  >
>()({
  activityName: STOCK_POOL_ACTIVITY_NAME,
  api: ADMIN_API_RESOURCES["stock-pools"],
  fields: STOCK_SYSTEM.fields.pool,
  getAll: getStockPoolListRows,
  load: getStockPool,
  nameLabel: "common.name",
  surface: "stockPools",
  write: sharedResultWrites(stockPoolRefusals)(
    stockPoolWrites,
    deleteStockPool,
  ),
});

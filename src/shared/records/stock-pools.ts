/** The pages and the API share each write and its activity line. */

import { withTransaction } from "#db/client.ts";
import {
  deleteStockPool,
  getStockPool,
  getStockPoolListRows,
  type StockPool,
  type StockPoolListRow,
  stockPoolWrites,
} from "#db/stock/pools.ts";
import { apiRecord } from "#shared/records/api-surfaces.ts";
import { stockRefusals } from "#shared/records/stock-refusals.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { DeleteVerdict, RecordShapeOf } from "#shared/rest/record.ts";
import { refusalVerdict, resultWrites } from "#shared/rest/record-command.ts";
import type { StockPoolFieldsInput } from "#shared/stock/fields.ts";
import {
  STOCK_POOL_FAILURE_STATUS,
  STOCK_POOL_LISTING_FAILURE_STATUS,
  type StockPoolListingFailure,
} from "#shared/stock/pools.ts";
import { STOCK_POOL_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const refusals = stockRefusals("stock.pool.error", STOCK_POOL_FAILURE_STATUS);
export const stockPoolListingRefusals = stockRefusals<StockPoolListingFailure>(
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
  ...apiRecord("stock-pools"),
  activityName: STOCK_POOL_ACTIVITY_NAME,
  fields: STOCK_SYSTEM.fields.pool,
  getAll: getStockPoolListRows,
  load: getStockPool,
  nameLabel: "stock.pool.delete.confirm_label",
  write: resultWrites<
    StockPool,
    StockPoolFieldsInput,
    keyof typeof STOCK_POOL_FAILURE_STATUS,
    DeleteVerdict
  >({
    ...refusals,
    ...stockPoolWrites,
    remove:
      ({ log }) =>
      (id, input) =>
        withTransaction<DeleteVerdict>(async (tx) => {
          const removed = await deleteStockPool(tx, id, input);
          if (!removed.ok) return refusalVerdict(refusals, removed.error);
          await log(removed.value, "deleted", tx);
          return { kind: "deleted" };
        }),
    transaction: "shared",
  }),
});

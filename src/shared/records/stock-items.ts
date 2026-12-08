/** The stock item record: the row the admin pages and the JSON API read, and
 *  the writes that both doors share. The write decides each refusal inside
 *  its transaction, where it reads the listing and the location. */

import {
  deleteStockItem,
  getStockItem,
  getStockItemList,
  type StockItem,
  type StockItemInput,
  type StockItemListRow,
  stockItemWrites,
} from "#db/stock/items.ts";
import {
  stockRecordSpec,
  stockRefusals,
} from "#shared/records/stock-refusals.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  STOCK_ITEM_FAILURE_STATUS,
  type StockItemFailure,
} from "#shared/stock/items.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";

/** The answers of an item command that writes nothing. The save, the status
 *  command, and the delete all read them. */
export const stockItemRefusals = stockRefusals<StockItemFailure>(
  "stock.item.error",
  STOCK_ITEM_FAILURE_STATUS,
);

export const stockItemRecord = defineNamedRowRecord<
  RecordShapeOf<StockItem, StockItemInput, StockItem, never, StockItemListRow>
>()(
  stockRecordSpec(
    "item",
    "stockItems",
    STOCK_ITEM_ACTIVITY_NAME,
    "stock.item.delete.confirm_label",
    getStockItemList,
    getStockItem,
    stockItemRefusals,
    STOCK_ITEM_MACHINE,
    stockItemWrites,
    deleteStockItem,
  ),
);

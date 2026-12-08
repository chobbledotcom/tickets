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
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  stockRefusals,
  stockResultWrites,
} from "#shared/records/stock-refusals.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { STOCK_ITEM_FAILURE_STATUS } from "#shared/stock/items.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

export const stockItemRefusals = stockRefusals(
  "stock.item.error",
  STOCK_ITEM_FAILURE_STATUS,
);

export const stockItemRecord = defineNamedRowRecord<
  RecordShapeOf<StockItem, StockItemInput, StockItem, never, StockItemListRow>
>()({
  activityName: STOCK_ITEM_ACTIVITY_NAME,
  api: ADMIN_API_RESOURCES["stock-items"],
  fields: STOCK_SYSTEM.fields.item,
  getAll: getStockItemList,
  load: getStockItem,
  nameLabel: "stock.item.delete.confirm_label",
  surface: "stockItems",
  write: stockResultWrites(stockItemRefusals, stockItemWrites, deleteStockItem),
});

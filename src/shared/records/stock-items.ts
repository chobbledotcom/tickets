/** The stock item record: the row the admin pages and the JSON API read, and
 *  the writes that both doors share. The write decides each refusal inside
 *  its transaction, where it reads the listing and the location. */

import {
  deleteStockItem,
  getAllStockItems,
  getStockItem,
  type StockItem,
  type StockItemInput,
  stockItemWrites,
} from "#db/stock/items.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { stockRefusals } from "#shared/records/stock-refusals.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { removeRow, resultWrites } from "#shared/rest/record-command.ts";
import {
  STOCK_ITEM_FAILURE_STATUS,
  type StockItemFailure,
} from "#shared/stock/items.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

export const stockItemRecord = defineNamedRowRecord<
  RecordShapeOf<StockItem, StockItemInput>
>()({
  activityName: STOCK_ITEM_ACTIVITY_NAME,
  api: ADMIN_API_RESOURCES["stock-items"],
  fields: STOCK_SYSTEM.fields.item,
  getAll: getAllStockItems,
  load: getStockItem,
  nameLabel: "common.name",
  surface: "stockItems",
  write: resultWrites<StockItem, StockItemInput, StockItemFailure>({
    ...stockRefusals("stock.item.error", STOCK_ITEM_FAILURE_STATUS),
    create: stockItemWrites.create,
    remove: removeRow((item) => deleteStockItem(item.id)),
    transaction: "shared",
    update: stockItemWrites.update,
  }),
});

/** The stock item record: the row the admin pages and the JSON API read, and
 *  the writes that both doors share. The write decides each refusal inside
 *  its transaction, where it reads the listing and the location. */

import {
  deleteStockItem,
  getAllStockItems,
  getStockItem,
  stockItemWrites,
  transitionStockItem,
} from "#db/stock/items.ts";
import {
  defineStockEntity,
  stockRefusalsFor,
} from "#shared/records/stock-refusals.ts";
import {
  STOCK_ACCESSORY_FAILURE_STATUS,
  type StockAccessoryFailure,
} from "#shared/stock/accessories.ts";
import {
  STOCK_ITEM_LISTING_FAILURE_STATUS,
  type StockItemListingFailure,
} from "#shared/stock/item-listings.ts";
import { STOCK_ITEM_FAILURE_STATUS } from "#shared/stock/items.ts";

const itemRefusals = stockRefusalsFor("stock.item.error");

/** The answers of a kit accessory link command that writes nothing. */
export const stockItemAccessoryRefusals = itemRefusals<StockAccessoryFailure>(
  STOCK_ACCESSORY_FAILURE_STATUS,
);

/** The answers of a listing link command that writes nothing. */
export const stockItemListingRefusals = itemRefusals<StockItemListingFailure>(
  STOCK_ITEM_LISTING_FAILURE_STATUS,
);

export const {
  record: stockItemRecord,
  refusals: stockItemRefusals,
  status: stockItemStatus,
} = defineStockEntity(
  "item",
  STOCK_ITEM_FAILURE_STATUS,
)({
  destroy: deleteStockItem,
  getAll: getAllStockItems,
  load: getStockItem,
  transition: transitionStockItem,
  writes: stockItemWrites,
});

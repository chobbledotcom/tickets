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
  stockRefusals,
} from "#shared/records/stock-refusals.ts";
import {
  STOCK_ACCESSORY_FAILURE_STATUS,
  type StockAccessoryFailure,
} from "#shared/stock/accessories.ts";
import {
  STOCK_ITEM_LISTING_FAILURE_STATUS,
  type StockItemListingFailure,
} from "#shared/stock/item-listings.ts";

/** The answers of a kit accessory link command that writes nothing. */
export const stockItemAccessoryRefusals = stockRefusals<StockAccessoryFailure>(
  "stock.item.error",
  STOCK_ACCESSORY_FAILURE_STATUS,
);

/** The answers of a listing link command that writes nothing. */
export const stockItemListingRefusals = stockRefusals<StockItemListingFailure>(
  "stock.item.error",
  STOCK_ITEM_LISTING_FAILURE_STATUS,
);

const stockItem = defineStockEntity("item", {
  destroy: deleteStockItem,
  getAll: getAllStockItems,
  load: getStockItem,
  transition: transitionStockItem,
  writes: stockItemWrites,
});

/** The answers of an item command that writes nothing. */
export const stockItemRefusals = stockItem.refusals;
export const stockItemRecord = stockItem.record;
/** The status command of a stock item. */
export const stockItemStatus = stockItem.status;

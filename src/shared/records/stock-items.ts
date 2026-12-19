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
  transitionStockItem,
} from "#db/stock/items.ts";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";
import {
  stockRecordSpec,
  stockRefusals,
  stockStatus,
} from "#shared/records/stock-refusals.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  STOCK_ACCESSORY_FAILURE_STATUS,
  type StockAccessoryFailure,
} from "#shared/stock/accessories.ts";
import {
  holdRefusal,
  type StockHoldError,
  type StockHoldFailure,
} from "#shared/stock/holds.ts";
import {
  STOCK_ITEM_LISTING_FAILURE_STATUS,
  type StockItemListingFailure,
} from "#shared/stock/item-listings.ts";
import {
  STOCK_ITEM_FAILURE_STATUS,
  type StockItemFailure,
} from "#shared/stock/items.ts";

/** The answers of an item command that writes nothing. The save, the status
 *  command, and the delete all read them. */
export const stockItemRefusals = stockRefusals<StockItemFailure>(
  "stock.item.error",
  STOCK_ITEM_FAILURE_STATUS,
);

export const stockHoldRefusals = stockRefusals<StockHoldError>(
  "stock.hold.error",
  {
    hold_invalid: 400,
    hold_missing: 404,
    hold_unavailable: 409,
    idempotency_conflict: 409,
    item_missing: 404,
    stale: 409,
    warehouse_disabled: 403,
  },
);

export const stockHoldFailureDetails = (failure: StockHoldFailure) => {
  const refusal = holdRefusal(failure);
  const error =
    refusal.code === "hold_unavailable"
      ? t("stock.hold.shortage", {
          count: refusal.available,
          day: formatDateLabel(refusal.conflictDay),
        })
      : stockHoldRefusals.message(refusal.code);
  return { ...refusal, error };
};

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

export const stockItemRecord = defineNamedRowRecord<
  RecordShapeOf<StockItem, StockItemInput>
>()(
  stockRecordSpec(
    "item",
    getAllStockItems,
    getStockItem,
    stockItemRefusals,
    stockItemWrites,
    deleteStockItem,
  ),
);

/** The status command of a stock item. */
export const stockItemStatus = stockStatus(
  "item",
  transitionStockItem,
  stockItemRefusals,
);

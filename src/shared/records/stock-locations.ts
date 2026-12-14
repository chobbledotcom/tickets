/** The stock location record: the row the admin pages and the JSON API read,
 *  and the writes that both doors share. The tree decides each refusal inside
 *  the write, where it reads the whole tree in one transaction. */

import {
  deleteStockLocation,
  getAllStockLocations,
  getStockLocation,
  stockLocationWrites,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import { defineStockEntity } from "#shared/records/stock-refusals.ts";
import { STOCK_LOCATION_FAILURE_STATUS } from "#shared/stock/commands.ts";

export const { record: stockLocationRecord, status: stockLocationStatus } =
  defineStockEntity(
    "location",
    STOCK_LOCATION_FAILURE_STATUS,
  )({
    destroy: deleteStockLocation,
    getAll: getAllStockLocations,
    load: getStockLocation,
    transition: transitionStockLocation,
    writes: stockLocationWrites,
  });

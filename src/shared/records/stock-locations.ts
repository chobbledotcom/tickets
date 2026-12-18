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

const stockLocation = defineStockEntity("location", {
  destroy: deleteStockLocation,
  getAll: getAllStockLocations,
  load: getStockLocation,
  transition: transitionStockLocation,
  writes: stockLocationWrites,
});

export const stockLocationRecord = stockLocation.record;
/** The status command of a stock location. */
export const stockLocationStatus = stockLocation.status;

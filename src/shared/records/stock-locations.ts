/** The stock location record: the row the admin pages and the JSON API read,
 *  and the writes that both doors share. The tree decides each refusal inside
 *  the write, where it reads the whole tree in one transaction. */

import {
  deleteStockLocation,
  getAllStockLocations,
  getStockLocation,
  type StockLocation,
  type StockLocationInput,
  type StockLocationWithCapacity,
  stockLocationWrites,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import {
  stockRecordSpec,
  stockRefusals,
  stockStatus,
} from "#shared/records/stock-refusals.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  STOCK_LOCATION_FAILURE_STATUS,
  type StockLocationFailure,
} from "#shared/stock/commands.ts";

/** The answers of a location command that writes nothing. The save, the
 *  status command, and the delete all read them. */
const stockLocationRefusals = stockRefusals<StockLocationFailure>(
  "stock.location.error",
  STOCK_LOCATION_FAILURE_STATUS,
);

export const stockLocationRecord = defineNamedRowRecord<
  RecordShapeOf<
    StockLocation,
    StockLocationInput,
    StockLocation,
    never,
    StockLocationWithCapacity
  >
>()(
  stockRecordSpec(
    "location",
    getAllStockLocations,
    getStockLocation,
    stockLocationRefusals,
    stockLocationWrites,
    deleteStockLocation,
  ),
);

/** The status command of a stock location. */
export const stockLocationStatus = stockStatus(
  "location",
  transitionStockLocation,
  stockLocationRefusals,
);

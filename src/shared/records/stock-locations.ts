/** The stock location record: the row the admin pages and the JSON API read,
 *  and the writes that both doors share. The tree decides each refusal inside
 *  the write, where it reads the whole tree in one transaction. */

import {
  deleteStockLocation,
  getAllStockLocations,
  getStockLocation,
  type StockLocation,
  type StockLocationInput,
  stockLocationWrites,
} from "#db/stock/locations.ts";
import {
  stockRecordSpec,
  stockRefusals,
} from "#shared/records/stock-refusals.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  STOCK_LOCATION_FAILURE_STATUS,
  type StockLocationFailure,
} from "#shared/stock/commands.ts";
import { STOCK_LOCATION_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_LOCATION_ACTIVITY_NAME } from "#shared/stock/primitives.ts";

/** The answers of a location command that writes nothing. The save, the
 *  status command, and the delete all read them. */
export const stockLocationRefusals = stockRefusals<StockLocationFailure>(
  "stock.location.error",
  STOCK_LOCATION_FAILURE_STATUS,
);

export const stockLocationRecord = defineNamedRowRecord<
  RecordShapeOf<StockLocation, StockLocationInput>
>()(
  stockRecordSpec(
    "location",
    "stockLocations",
    STOCK_LOCATION_ACTIVITY_NAME,
    "common.name",
    getAllStockLocations,
    getStockLocation,
    stockLocationRefusals,
    STOCK_LOCATION_MACHINE,
    stockLocationWrites,
    deleteStockLocation,
  ),
);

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
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { DeleteVerdict, RecordShapeOf } from "#shared/rest/record.ts";
import {
  type RefusalWords,
  removeRowOrRefuse,
  resultWrites,
} from "#shared/rest/record-command.ts";
import {
  STOCK_LOCATION_FAILURE_STATUS,
  type StockLocationFailure,
  type StockLocationSaveFailure,
} from "#shared/stock/commands.ts";
import { stockLocationDeletable } from "#shared/stock/machines.ts";
import { STOCK_LOCATION_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/** The answer of each reason that a location command writes nothing. The
 *  save, the status command, and the delete all read these words, at the
 *  pages and at the JSON API. */
export const stockLocationRefusals = {
  message: (error: StockLocationFailure) => t(`stock.location.error.${error}`),
  notFound: "notFound",
  status: (error: StockLocationFailure) => STOCK_LOCATION_FAILURE_STATUS[error],
} as const satisfies RefusalWords<StockLocationFailure>;

export const stockLocationRecord = defineNamedRowRecord<
  RecordShapeOf<StockLocation, StockLocationInput>
>()({
  activityName: STOCK_LOCATION_ACTIVITY_NAME,
  api: ADMIN_API_RESOURCES["stock-locations"],
  deleteBlock: (location) =>
    stockLocationDeletable(location)
      ? null
      : stockLocationRefusals.message("not_retired"),
  fields: STOCK_SYSTEM.fields.location,
  getAll: getAllStockLocations,
  load: getStockLocation,
  nameLabel: "common.name",
  surface: "stockLocations",
  write: resultWrites<
    StockLocation,
    StockLocationInput,
    StockLocationSaveFailure,
    DeleteVerdict
  >({
    ...stockLocationRefusals,
    create: stockLocationWrites.create,
    remove: removeRowOrRefuse({
      ...stockLocationRefusals,
      destroy: (location: StockLocation) => deleteStockLocation(location.id),
    }),
    transaction: "shared",
    update: stockLocationWrites.update,
  }),
});

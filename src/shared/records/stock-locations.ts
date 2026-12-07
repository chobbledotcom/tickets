/** The stock location record: the row the admin pages and the JSON API read,
 *  and the writes that both doors share. The tree decides each refusal inside
 *  the write, where it reads the whole tree in one transaction. */

import {
  deleteStockLocation,
  getAllStockLocations,
  getStockLocation,
  type StockLocation,
  type StockLocationInput,
  type StockLocationSaveError,
  stockLocationWrites,
} from "#db/stock/locations.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { DeleteVerdict, RecordShapeOf } from "#shared/rest/record.ts";
import {
  removeRowOrRefuse,
  resultWrites,
} from "#shared/rest/record-command.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

export const stockLocationRecord = defineNamedRowRecord<
  RecordShapeOf<StockLocation, StockLocationInput>
>()({
  activityName: "Stock location",
  api: ADMIN_API_RESOURCES["stock-locations"],
  fields: STOCK_SYSTEM.fields.location,
  getAll: getAllStockLocations,
  load: getStockLocation,
  nameLabel: "common.name",
  surface: "stockLocations",
  write: resultWrites<
    StockLocation,
    StockLocationInput,
    StockLocationSaveError | "notFound",
    DeleteVerdict
  >({
    create: stockLocationWrites.create,
    message: (error) => t(`stock.location.error.${error}`),
    notFound: "notFound",
    remove: removeRowOrRefuse({
      destroy: (location: StockLocation) => deleteStockLocation(location.id),
      message: (error) => t(`stock.location.error.${error}`),
      notFound: "not-found",
    }),
    transaction: "shared",
    update: stockLocationWrites.update,
  }),
});

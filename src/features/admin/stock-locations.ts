/**
 * Admin stock location routes: the record pages, and the button that moves a
 * location to another status. Both doors read the one stock location record.
 */

import {
  getStockLocationCapacity,
  type StockLocation,
} from "#db/stock/locations.ts";
import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  stockLocationRecord,
  stockLocationStatus,
} from "#shared/records/stock-locations.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import {
  getStockLocationForm,
  getStockLocationPages,
  StockLocationEditPanel,
  stockLocationDeletePage,
} from "#templates/admin/stock/locations.tsx";
import { submittedValueProps } from "./entity-write-tab.ts";
import { recordEditPage } from "./record-edit-page.ts";
import { revisionForm } from "./stock-form-input.ts";
import { stockRecordExtras } from "./stock-record-extras.ts";
import { stockRecordRoutes } from "./stock-status.ts";

const locationExtras = stockRecordExtras(
  "stock_location",
  stockLocationRecord.load,
);

const stockLocationPage: EditEntityPage<StockLocation> = recordEditPage(
  stockLocationRecord,
  {
    ...locationExtras.pageConfig,
    edit: async (location, _ctx, rejected) =>
      StockLocationEditPanel({
        capacity: await getStockLocationCapacity(location.id),
        location,
        ...submittedValueProps(rejected),
      }),
  },
);

const pages = recordPages(stockLocationRecord, {
  ...revisionForm(STOCK_SYSTEM.fields.location, getStockLocationForm),
  renderDelete: stockLocationDeletePage,
  renderEditError: stockLocationPage.renderEditError,
  ...pageRenders(getStockLocationPages),
});

export const adminHandlers = defineAdminRoutes({
  ...stockRecordRoutes({
    pages,
    record: stockLocationRecord,
    status: stockLocationStatus,
    tabs: stockLocationPage,
  }),
  ...locationExtras.routes,
});

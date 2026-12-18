/**
 * Admin stock location routes: the record pages, and the button that moves a
 * location to another status. Both doors read the one stock location record.
 */

import {
  getStockLocationCapacity,
  type StockLocation,
} from "#db/stock/locations.ts";
import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { recordPanelPage } from "#routes/admin/record-edit-page.ts";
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
  StockLocationOverview,
  stockLocationDeletePage,
  stockLocationEditPanel,
} from "#templates/admin/stock/locations.tsx";
import { revisionForm } from "./form-input.ts";
import { stockRecordExtras } from "./record-extras.ts";
import { stockRecordRoutes } from "./status.ts";

const locationExtras = stockRecordExtras(
  "stock_location",
  stockLocationRecord.load,
);

const stockLocationPage: EditEntityPage<StockLocation> = recordPanelPage(
  stockLocationRecord,
  stockLocationEditPanel,
  {
    ...locationExtras.pageConfig,
    overview: async (location) =>
      StockLocationOverview({
        capacity: await getStockLocationCapacity(location.id),
        location,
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

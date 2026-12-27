/**
 * Admin stock location routes: the record pages, and the button that moves a
 * location to another status. Both doors read the one stock location record.
 */

import {
  type StockLocation,
  stockLocationCapacityPart,
} from "#db/stock/locations.ts";
import type { EditEntityPage } from "#features/admin/entity-write-tab.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { featureRoutes } from "#features/route-gates.ts";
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
import { recordPanelPage } from "./record-edit-page.ts";
import { revisionForm } from "./stock-form-input.ts";
import { stockRecordExtras } from "./stock-record-extras.ts";
import { stockRecordRoutes } from "./stock-status.ts";

const locationExtras = stockRecordExtras(
  "stock_location",
  stockLocationRecord.load,
);

const stockLocationPage: EditEntityPage<StockLocation> = recordPanelPage(
  stockLocationRecord,
  stockLocationEditPanel,
  {
    ...locationExtras.pageConfig,
    overview: locationExtras.withNotes(
      (location) => stockLocationCapacityPart(location.id),
      (capacity, location) => StockLocationOverview({ capacity, location }),
    ),
  },
);

const pages = recordPages(stockLocationRecord, {
  ...revisionForm(STOCK_SYSTEM.fields.location, getStockLocationForm),
  renderDelete: stockLocationDeletePage,
  renderEditError: stockLocationPage.renderEditError,
  ...pageRenders(getStockLocationPages),
});

const stockLocationRoutes = defineAdminRoutes({
  ...stockRecordRoutes({
    pages,
    record: stockLocationRecord,
    status: stockLocationStatus,
    tabs: stockLocationPage,
  }),
  ...locationExtras.routes,
});

export const adminHandlers = featureRoutes("warehouse", stockLocationRoutes);

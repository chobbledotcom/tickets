/**
 * Admin stock location routes: the record pages, and the button that moves a
 * location to another status. Both doors read the one stock location record.
 */

import {
  type StockLocation,
  stockLocationCapacityPart,
} from "#db/stock/locations.ts";
import { panelPart } from "#features/admin/entity-pages.ts";
import type { EditEntityPage } from "#features/admin/entity-write-tab.ts";
import { recordPanelPage } from "#features/admin/record-edit-page.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { featureRoutes } from "#features/http/route-gates.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import { revisionForm } from "./form-input.ts";
import {
  stockLocationRecord,
  stockLocationStatus,
} from "./locations-record.ts";
import {
  getStockLocationForm,
  getStockLocationPages,
  StockLocationOverview,
  stockLocationDeletePage,
  stockLocationEditPanel,
} from "./locations-templates.tsx";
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
    overview: panelPart(
      (id) => stockLocationCapacityPart(id),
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

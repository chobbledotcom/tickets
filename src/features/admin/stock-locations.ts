/**
 * Admin stock location routes: the record pages, and the button that moves a
 * location to another status. Both doors read the one stock location record.
 */

import {
  type StockLocation,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  stockLocationRecord,
  stockLocationRefusals,
} from "#shared/records/stock-locations.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { STOCK_LOCATION_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import {
  getStockLocationForm,
  getStockLocationPages,
  StockLocationEditPanel,
  stockLocationDeletePage,
} from "#templates/admin/stock/locations.tsx";
import { recordPanelPage } from "./record-edit-page.ts";
import { revisionFormInput } from "./stock-form-input.ts";
import { stockRecordRoutes } from "./stock-status.ts";

const stockLocationPage: EditEntityPage<StockLocation> = recordPanelPage(
  stockLocationRecord,
  (location, submitted) => StockLocationEditPanel({ location, ...submitted }),
);

const pages = recordPages(stockLocationRecord, {
  form: getStockLocationForm(),
  renderDelete: stockLocationDeletePage,
  renderEditError: stockLocationPage.renderEditError,
  ...pageRenders(getStockLocationPages),
  toInput: revisionFormInput(
    STOCK_SYSTEM.fields.location,
    getStockLocationForm,
  ),
});

export const adminHandlers = defineAdminRoutes(
  stockRecordRoutes(
    stockLocationRecord,
    pages,
    stockLocationPage,
    transitionStockLocation,
    STOCK_LOCATION_MACHINE.readForm,
    stockLocationRefusals,
  ),
);

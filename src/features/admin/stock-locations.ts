/**
 * Admin stock location routes. Both doors read the one stock location
 * record.
 */

import type { StockLocation } from "#db/stock/locations.ts";
import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import { formFieldsInput, shownFieldKeys } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { parseSignedInt } from "#shared/validation/number.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import {
  getStockLocationForm,
  getStockLocationPages,
  StockLocationEditPanel,
  stockLocationDeletePage,
} from "#templates/admin/stock/locations.tsx";
import { recordPanelPage } from "./record-edit-page.ts";

const stockLocationPage: EditEntityPage<StockLocation> = recordPanelPage(
  stockLocationRecord,
  (location, submitted) => StockLocationEditPanel({ location, ...submitted }),
);

const FIELDS = STOCK_SYSTEM.fields.location;

/** The form shows a box for each field. */
const shownFields = (): ReadonlySet<string> =>
  shownFieldKeys(FIELDS, getStockLocationForm().fields, []);

const pages = recordPages(stockLocationRecord, {
  form: getStockLocationForm(),
  renderDelete: stockLocationDeletePage,
  renderEditError: stockLocationPage.renderEditError,
  ...pageRenders(getStockLocationPages),
  // The edit page sends the revision that it read. A create sends none.
  toInput: (values, form) => ({
    ...formFieldsInput(FIELDS, values, shownFields()),
    expectedRevision: parseSignedInt(form.getString("revision")),
  }),
});

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(stockLocationRecord, pages, stockLocationPage),
});

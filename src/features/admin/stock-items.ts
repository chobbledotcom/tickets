/**
 * Admin stock item routes: the record pages. Each page that shows the form
 * or the list reads the listings and the locations that an item can name.
 */

import { getAllListings } from "#db/listings/records.ts";
import { getAllStockLocations } from "#db/stock/locations.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { stockItemRecord } from "#shared/records/stock-items.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  getStockItemForm,
  type StockItemChoices,
  StockItemEditPanel,
  stockItemDeletePage,
  stockItemPages,
} from "#templates/admin/stock/items.tsx";
import { submittedValueProps } from "./entity-write-tab.ts";
import { recordEditPage } from "./record-edit-page.ts";
import { revisionFormInput } from "./stock-form-input.ts";

/** Each listing and each location, for the lists of the form. */
const loadChoices = async (): Promise<StockItemChoices> => {
  const [listings, locations] = await Promise.all([
    getAllListings(),
    getAllStockLocations(),
  ]);
  return { listings, locations };
};

const stockItemPage = recordEditPage(stockItemRecord, {
  edit: async (item, _ctx, rejected) =>
    StockItemEditPanel({
      choices: await loadChoices(),
      item,
      ...submittedValueProps(rejected),
    }),
});

const loadPages = async () => stockItemPages(await loadChoices());

const pages = recordPages(stockItemRecord, {
  form: getStockItemForm(),
  renderDelete: stockItemDeletePage,
  renderEditError: stockItemPage.renderEditError,
  renderList: async (...args) => (await loadPages()).listPage(...args),
  renderNew: async (...args) => (await loadPages()).newPage(...args),
  toInput: revisionFormInput(STOCK_SYSTEM.fields.item, getStockItemForm),
});

export const adminHandlers = defineAdminRoutes(
  recordRoutes(stockItemRecord, pages, stockItemPage),
);

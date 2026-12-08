/**
 * Admin stock item routes: the record pages. Each page that shows the form
 * or the list reads the listings and the locations that an item can name.
 */

import { stockItemChoices } from "#db/stock/items.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { stockItemRecord } from "#shared/records/stock-items.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  getStockItemForm,
  StockItemEditPanel,
  stockItemDeletePage,
  stockItemListPage,
  stockItemNewPage,
} from "#templates/admin/stock/items.tsx";
import { submittedValueProps } from "./entity-write-tab.ts";
import { recordEditPage } from "./record-edit-page.ts";
import { revisionFormInput } from "./stock-form-input.ts";

const stockItemPage = recordEditPage(stockItemRecord, {
  edit: async (item, _ctx, rejected) =>
    StockItemEditPanel({
      choices: await stockItemChoices(),
      item,
      ...submittedValueProps(rejected),
    }),
});

const pages = recordPages(stockItemRecord, {
  form: getStockItemForm(),
  renderDelete: stockItemDeletePage,
  renderEditError: stockItemPage.renderEditError,
  renderList: stockItemListPage,
  renderNew: async (...args) =>
    stockItemNewPage(await stockItemChoices())(...args),
  toInput: revisionFormInput(STOCK_SYSTEM.fields.item, getStockItemForm),
});

export const adminHandlers = defineAdminRoutes(
  recordRoutes(stockItemRecord, pages, stockItemPage),
);

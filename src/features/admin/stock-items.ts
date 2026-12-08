/**
 * Admin stock item routes: the record pages, and the button that moves an
 * item to another status. Each page that shows the form or the list reads
 * the listings and the locations that an item can name.
 */

import {
  stockItemChoices,
  stockItemEditData,
  transitionStockItem,
} from "#db/stock/items.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  stockItemRecord,
  stockItemRefusals,
} from "#shared/records/stock-items.ts";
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
import { stockRecordRoutes } from "./stock-status.ts";

const stockItemPage = recordEditPage(stockItemRecord, {
  edit: async (item, _ctx, rejected) =>
    StockItemEditPanel({
      ...(await stockItemEditData(item.id)),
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
  stockRecordRoutes({
    move: transitionStockItem,
    pages,
    record: stockItemRecord,
    refusals: stockItemRefusals,
    tabs: stockItemPage,
  }),
);

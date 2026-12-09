/**
 * Admin stock item routes: the record pages, and the button that moves an
 * item to another status. Each page that shows the form or the list reads
 * the listings and the locations that an item can name.
 */

import {
  attachStockItemAccessory,
  detachStockItemAccessory,
} from "#db/stock/accessories.ts";
import {
  type StockItem,
  stockItemChoices,
  stockItemEditData,
} from "#db/stock/items.ts";
import { t } from "#i18n";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";
import { createEntityHandler, createIdEntityHandler } from "#routes/entity.ts";
import { adminRedirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import {
  stockItemAccessoryRefusals,
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import { refusalVerdict } from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import type { Result } from "#shared/result.ts";
import {
  readAttachAccessoryForm,
  type StockAccessoryFailure,
} from "#shared/stock/accessories.ts";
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
import { revisionForm } from "./stock-form-input.ts";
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
  ...revisionForm(STOCK_SYSTEM.fields.item, getStockItemForm),
  renderDelete: stockItemDeletePage,
  renderEditError: stockItemPage.renderEditError,
  renderList: stockItemListPage,
  renderNew: async (...args) =>
    stockItemNewPage(await stockItemChoices())(...args),
});

const KIT_FORM_ERRORS = {
  accessory_missing: "stock.item.error.accessory_missing",
  quantity_invalid: "stock.kit.quantity_invalid",
} as const;

const kitActionResponse = (
  targetId: number,
  successKey: string,
  result: Result<unknown, StockAccessoryFailure>,
): Response | Promise<Response> =>
  result.ok
    ? adminRedirect("stockItem", { id: targetId }, t(successKey), true)
    : pageFailureResponse(
        refusalVerdict(stockItemAccessoryRefusals, result.error),
        adminPath("stockItem", { id: targetId }),
      );

const handleAttachAccessory = createIdEntityHandler(stockItemRecord.load)(
  formGuardAt("stockItemAccessoryAttach"),
)(async (item, _session, form) => {
  const read = readAttachAccessoryForm(form);
  if (!read.ok) {
    return adminRedirect(
      "stockItem",
      { id: item.id },
      t(KIT_FORM_ERRORS[read.error]),
      false,
    );
  }
  return kitActionResponse(
    item.id,
    "stock.item.success.accessory_attached",
    await attachStockItemAccessory(item.id, read.value),
  );
});

const handleDetachAccessory = createEntityHandler<
  { accessoryId: number; id: number },
  StockItem
>(({ id }) => stockItemRecord.load(id))(
  formGuardAt("stockItemAccessoryDetach"),
)(async (item, _session, form, _request, params) => {
  const targetId =
    form.getString("from") === "accessory" ? params.accessoryId : item.id;
  return kitActionResponse(
    targetId,
    "stock.item.success.accessory_detached",
    await detachStockItemAccessory(item.id, params.accessoryId),
  );
});

export const adminHandlers = defineAdminRoutes({
  ...stockRecordRoutes({
    pages,
    record: stockItemRecord,
    status: stockItemStatus,
    tabs: stockItemPage,
  }),
  ...destinationRoutes({
    stockItemAccessoryAttach: { post: handleAttachAccessory },
    stockItemAccessoryDetach: { post: handleDetachAccessory },
  }),
});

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
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  isPositiveSafeInteger,
  parseSignedInt,
} from "#shared/validation/number.ts";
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

const positiveFieldOrNull = (raw: string, fallback?: number): number | null => {
  const trimmed = raw.trim();
  if (trimmed === "" && fallback !== undefined) return fallback;
  const parsed = parseSignedInt(trimmed);
  return parsed !== null && isPositiveSafeInteger(parsed) ? parsed : null;
};

const kitFormError = (id: number, key: string): Response =>
  adminRedirect("stockItem", { id }, t(key), false);

const handleAttachAccessory = createIdEntityHandler(stockItemRecord.load)(
  formGuardAt("stockItemAccessoryAttach"),
)(async (item, _session, form) => {
  const accessoryItemId = positiveFieldOrNull(
    form.getString("accessoryItemId"),
  );
  if (accessoryItemId === null) {
    return kitFormError(item.id, "stock.item.error.accessory_missing");
  }
  const quantityRequired = positiveFieldOrNull(
    form.getString("quantityRequired"),
    1,
  );
  if (quantityRequired === null) {
    return kitFormError(item.id, "stock.kit.quantity_invalid");
  }
  const attached = await attachStockItemAccessory(item.id, {
    accessoryItemId,
    packedInsideParent: form.getString("packedInsideParent") === "true",
    quantityRequired,
    requiredInKit: form.getString("requiredInKit") === "true",
  });
  return attached.ok
    ? adminRedirect(
        "stockItem",
        { id: item.id },
        t("stock.item.success.accessory_attached"),
        true,
      )
    : pageFailureResponse(
        refusalVerdict(stockItemAccessoryRefusals, attached.error),
        adminPath("stockItem", { id: item.id }),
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
  const detached = await detachStockItemAccessory(item.id, params.accessoryId);
  return detached.ok
    ? adminRedirect(
        "stockItem",
        { id: targetId },
        t("stock.item.success.accessory_detached"),
        true,
      )
    : pageFailureResponse(
        refusalVerdict(stockItemAccessoryRefusals, detached.error),
        adminPath("stockItem", { id: targetId }),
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

/**
 * Admin stock item routes: the record pages, and the button that moves an
 * item to another status. Each page that shows the form or the list reads
 * the listings and the locations that an item can name.
 */

import { attachStockItemAccessory, kitLinkOps } from "#db/stock/accessories.ts";
import {
  attachStockItemListing,
  listingLinkOps,
} from "#db/stock/item-listings.ts";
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
  stockItemListingRefusals,
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import type { Result } from "#shared/result.ts";
import { readAttachAccessoryForm } from "#shared/stock/accessories.ts";
import { readAttachItemListingForm } from "#shared/stock/item-listings.ts";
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

const LINK_FORM_ERRORS = {
  accessory_missing: "stock.item.error.accessory_missing",
  listing_missing: "stock.item.error.listing_missing",
  quantity_invalid: "stock.kit.quantity_invalid",
} as const;

const itemLinkActionResponse = <Failure extends string>(
  refusals: RefusalWords<Failure>,
  targetId: number,
  successKey: string,
  result: Result<unknown, Failure>,
): Response | Promise<Response> =>
  result.ok
    ? adminRedirect("stockItem", { id: targetId }, t(successKey), true)
    : pageFailureResponse(
        refusalVerdict(refusals, result.error),
        adminPath("stockItem", { id: targetId }),
      );

/* jscpd:ignore-start -- static data, not code */
const ITEM_LINK_CONFIG = {
  accessory: {
    attachDestination: "stockItemAccessoryAttach",
    detachDestination: "stockItemAccessoryDetach",
    param: "accessoryId",
  },
  listing: {
    attachDestination: "stockItemListingAttach",
    detachDestination: "stockItemListingDetach",
    param: "listingId",
  },
} as const;
/* jscpd:ignore-end */

const itemLinkHandlers = <
  Kind extends keyof typeof ITEM_LINK_CONFIG,
  Input,
  Failure extends string,
>(
  kind: Kind,
  spec: {
    readonly attach: (
      id: number,
      input: Input,
    ) => Promise<Result<unknown, Failure>>;
    readonly detach: (
      id: number,
      childId: number,
    ) => Promise<Result<void, Failure>>;
    readonly read: (
      form: Parameters<typeof readAttachAccessoryForm>[0],
    ) => Result<Input, keyof typeof LINK_FORM_ERRORS>;
    readonly redirectTarget?: (
      item: StockItem,
      form: Parameters<typeof readAttachAccessoryForm>[0],
      childId: number,
    ) => number;
    readonly refusals: RefusalWords<Failure>;
  },
) => {
  const { attachDestination, detachDestination, param } =
    ITEM_LINK_CONFIG[kind];
  type Param = (typeof ITEM_LINK_CONFIG)[Kind]["param"];
  return {
    attach: createIdEntityHandler(stockItemRecord.load)(
      formGuardAt(attachDestination),
    )(async (item, _session, form) => {
      const read = spec.read(form);
      if (!read.ok) {
        return adminRedirect(
          "stockItem",
          { id: item.id },
          t(LINK_FORM_ERRORS[read.error]),
          false,
        );
      }
      return itemLinkActionResponse(
        spec.refusals,
        item.id,
        `stock.item.success.${kind}_attached`,
        await spec.attach(item.id, read.value),
      );
    }),
    detach: createEntityHandler<
      { id: number } & Record<Param, number>,
      StockItem
    >(({ id }) => stockItemRecord.load(id))(formGuardAt(detachDestination))(
      async (item, _session, form, _request, params) => {
        const childId = params[param as Param];
        return itemLinkActionResponse(
          spec.refusals,
          spec.redirectTarget?.(item, form, childId) ?? item.id,
          `stock.item.success.${kind}_detached`,
          await spec.detach(item.id, childId),
        );
      },
    ),
  };
};

const accessoryHandlers = itemLinkHandlers("accessory", {
  attach: attachStockItemAccessory,
  detach: kitLinkOps.detach,
  read: readAttachAccessoryForm,
  redirectTarget: (item, form, accessoryId) =>
    form.getString("from") === "accessory" ? accessoryId : item.id,
  refusals: stockItemAccessoryRefusals,
});

const listingHandlers = itemLinkHandlers("listing", {
  attach: attachStockItemListing,
  detach: listingLinkOps.detach,
  read: readAttachItemListingForm,
  refusals: stockItemListingRefusals,
});

export const adminHandlers = defineAdminRoutes({
  ...stockRecordRoutes({
    pages,
    record: stockItemRecord,
    status: stockItemStatus,
    tabs: stockItemPage,
  }),
  ...destinationRoutes({
    stockItemAccessoryAttach: { post: accessoryHandlers.attach },
    stockItemAccessoryDetach: { post: accessoryHandlers.detach },
    stockItemListingAttach: { post: listingHandlers.attach },
    stockItemListingDetach: { post: listingHandlers.detach },
  }),
});

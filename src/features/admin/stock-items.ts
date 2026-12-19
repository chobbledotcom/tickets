/** Stock item pages, status changes, and relationship commands. */

import { pick } from "@std/collections/pick";
import { attachStockItemAccessory, kitLinkOps } from "#db/stock/accessories.ts";
import {
  attachStockItemListing,
  listingLinkOps,
} from "#db/stock/item-listings.ts";
import {
  type StockItem,
  stockItemChoices,
  stockItemOverviewData,
} from "#db/stock/items.ts";
import {
  getStockFilterChoices,
  listedStockItems,
  parseStockRequestFilters,
  queryFilteredStockItems,
} from "#db/stock/query.ts";
import { requiredMapValue } from "#fp";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { applyFlash } from "#routes/csrf.ts";
import { createEntityHandler, createIdEntityHandler } from "#routes/entity.ts";
import { htmlResponse } from "#routes/response.ts";
import {
  guardedDestinationRoute,
  guardedDestinationRoutes,
} from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import {
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import type { Result } from "#shared/result.ts";
import { readAttachAccessoryForm } from "#shared/stock/accessories.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  getStockItemForm,
  StockItemEditPanel,
  type StockItemListRow,
  type StockItemListView,
  StockItemOverviewPanel,
  stockItemDeletePage,
  stockItemListPage,
  stockItemNewPage,
} from "#templates/admin/stock/items.tsx";
import { submittedValueProps } from "./entity-write-tab.ts";
import { recordEditPage } from "./record-edit-page.ts";
import { revisionForm } from "./stock-form-input.ts";
import {
  itemLinkActionResponse,
  type LinkFormError,
  runLinkAttachForm,
} from "./stock-link-actions.ts";
import { stockRecordExtras } from "./stock-record-extras.ts";
import { stockRecordRoutes } from "./stock-status.ts";

const itemExtras = stockRecordExtras("stock_item", stockItemRecord.load);

const stockItemPage = recordEditPage(stockItemRecord, {
  ...itemExtras.pageConfig,
  edit: async (item, _ctx, rejected) =>
    StockItemEditPanel({
      choices: await stockItemChoices(),
      item,
      ...submittedValueProps(rejected),
    }),
  overview: async (item) =>
    StockItemOverviewPanel(
      item,
      await stockItemOverviewData(item, !isReadOnly()),
    ),
});

/** The rows and totals of the list, or none of either when the page refuses
 *  its filters. A wider list under a refused filter reads as the answer. */
const stockItemListContent = async (
  request: Request,
): Promise<{
  readonly rows: StockItemListRow[];
  readonly status: 200 | 400;
  readonly view: StockItemListView;
}> => {
  const { errors, filters } = parseStockRequestFilters(request);
  const params = new URL(request.url).searchParams;
  if (errors.length > 0) {
    const choices = await getStockFilterChoices();
    return {
      rows: [],
      status: 400,
      view: {
        bar: {
          ...choices,
          attributeCatalog: [],
          attributeFilters: [],
          errors,
          filters,
          params,
        },
        summary: null,
      },
    };
  }
  const loaded = await queryFilteredStockItems(filters, {
    columns: listedStockItems,
    includeKitReadiness: true,
  });
  return {
    rows: loaded.items.map((item) => ({
      ...pick(item, ["id", "itemKind", "name", "quantity", "sku", "status"]),
      kitReadiness: requiredMapValue(loaded.kitReadinessByItem, item.id),
      listingNames: loaded.listingNamesByItem.get(item.id) ?? [],
      locationPath: requiredMapValue(loaded.locationPathById, item.locationId),
    })),
    status: 200,
    view: {
      bar: {
        attributeCatalog: loaded.attributeCatalog,
        attributeFilters: loaded.attributeFilters,
        errors,
        filters,
        listings: loaded.listings,
        locations: loaded.locations,
        params,
      },
      summary: loaded.summary,
    },
  };
};

const renderStockItemsList = async (
  request: Request,
  session: Parameters<typeof stockItemListPage>[2],
) => {
  const flash = applyFlash(request);
  const { rows, status, view } = await stockItemListContent(request);
  return htmlResponse(
    stockItemListPage(rows, view, session, flash.success, flash.error),
    status,
  );
};

const pages = recordPages(stockItemRecord, {
  ...revisionForm(STOCK_SYSTEM.fields.item, getStockItemForm),
  renderDelete: stockItemDeletePage,
  renderEditError: stockItemPage.renderEditError,
  renderNew: async (...args) =>
    stockItemNewPage(await stockItemChoices())(...args),
});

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

const itemLinkRoutes = <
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
    readonly detachReturnPath: (
      item: StockItem,
      form: Parameters<typeof readAttachAccessoryForm>[0],
      childId: number,
    ) => string;
    readonly detachSuccessKey?: (
      form: Parameters<typeof readAttachAccessoryForm>[0],
    ) => string;
    readonly read: (
      form: Parameters<typeof readAttachAccessoryForm>[0],
    ) => Result<Input, LinkFormError>;
    readonly refusals: RefusalWords<Failure>;
  },
) => {
  const { attachDestination, detachDestination, param } =
    ITEM_LINK_CONFIG[kind];
  type Param = (typeof ITEM_LINK_CONFIG)[Kind]["param"];
  return {
    ...guardedDestinationRoute(attachDestination, {
      post: ({ formGuard }) =>
        createIdEntityHandler(stockItemRecord.load)(formGuard)(
          (item, _session, form) =>
            runLinkAttachForm({
              attach: (input) => spec.attach(item.id, input),
              form,
              read: spec.read,
              refusals: spec.refusals,
              returnPath: adminPath("stockItem", { id: item.id }),
              successKey: `stock.item.success.${kind}_attached`,
            }),
        ),
    }),
    ...guardedDestinationRoute(detachDestination, {
      post: ({ formGuard }) =>
        createEntityHandler<{ id: number } & Record<Param, number>, StockItem>(
          ({ id }) => stockItemRecord.load(id),
        )(formGuard)(async (item, _session, form, _request, params) => {
          const childId = params[param as Param];
          return itemLinkActionResponse(
            spec.refusals,
            spec.detachReturnPath(item, form, childId),
            spec.detachSuccessKey?.(form) ??
              `stock.item.success.${kind}_detached`,
            await spec.detach(item.id, childId),
          );
        }),
    }),
  };
};

const readListingLinkForm = readLinkTargetForm("listingId", "listing_missing");

const accessoryRoutes = itemLinkRoutes("accessory", {
  attach: attachStockItemAccessory,
  detach: kitLinkOps.detach,
  detachReturnPath: (item, form, accessoryId) =>
    adminPath("stockItem", {
      id: form.getString("from") === "accessory" ? accessoryId : item.id,
    }),
  read: readAttachAccessoryForm,
  refusals: stockItemAccessoryRefusals,
});

const listingRoutes = itemLinkRoutes("listing", {
  attach: (stockItemId, { id, quantityRequired }) =>
    attachStockItemListing(stockItemId, id, quantityRequired),
  detach: listingLinkOps.detach,
  detachReturnPath: (item, form, listingId) =>
    form.getString("from") === "listing"
      ? adminPath("listingStock", { id: listingId })
      : adminPath("stockItem", { id: item.id }),
  detachSuccessKey: (form) =>
    form.getString("from") === "listing"
      ? "stock.listing_stock.detached"
      : "stock.item.success.listing_detached",
  read: readListingLinkForm,
  refusals: stockItemListingRefusals,
});

export const adminHandlers = defineAdminRoutes({
  ...stockRecordRoutes({
    pages,
    record: stockItemRecord,
    status: stockItemStatus,
    tabs: stockItemPage,
  }),
  ...itemExtras.routes,
  ...accessoryRoutes,
  ...listingRoutes,
  ...guardedDestinationRoutes({
    stockItems: {
      get: ({ responsePage }) =>
        responsePage((session, request) =>
          renderStockItemsList(request, session),
        ),
    },
  }),
});

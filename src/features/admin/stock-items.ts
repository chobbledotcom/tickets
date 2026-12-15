/** Stock item pages, status changes, and relationship commands. */

import { pick } from "@std/collections/pick";
import { attachStockItemAccessory, kitLinkOps } from "#db/stock/accessories.ts";
import { getStockAllocationForConfirm } from "#db/stock/allocation-reads.ts";
import { transitionStockAllocations } from "#db/stock/allocation-transitions.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import { stockItemOverviewData } from "#db/stock/item-reads.ts";
import { type StockItem, stockItemChoices } from "#db/stock/items.ts";
import {
  getStockFilterChoices,
  listedStockItems,
  parseStockRequestFilters,
  queryFilteredStockItems,
} from "#db/stock/query.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { adminReturnPath } from "#routes/admin/login-return.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";
import { applyFlash } from "#routes/csrf.ts";
import { createEntityHandler, createIdEntityHandler } from "#routes/entity.ts";
import { htmlResponse, notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt, pageGuardAt } from "#routes/route-gates.ts";
import type { RouteParams } from "#routes/router.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import {
  formatAllocationWarnings,
  stockAllocationRefusals,
} from "#shared/records/stock-allocations.ts";
import {
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import type { Result } from "#shared/result.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { readAttachAccessoryForm } from "#shared/stock/accessories.ts";
import {
  type AllocationTransitionTarget,
  readAllocationTransitionForm,
} from "#shared/stock/allocation-wire.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";
import type { StockAllocationEvent } from "#shared/stock/machines.ts";
import { formRevisionOrNull } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { stockAllocationMarkLostPage } from "#templates/admin/stock/allocation-actions.tsx";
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
      await stockItemOverviewData(
        item,
        !isReadOnly(),
        await requireRequestPrivateKey(),
      ),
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

const handleStockItemsListGet = (request: Request) =>
  pageGuardAt("stockItems")(request, async (session) => {
    const flash = applyFlash(request);
    const { rows, status, view } = await stockItemListContent(request);
    return htmlResponse(
      stockItemListPage(rows, view, session, flash.success, flash.error),
      status,
    );
  });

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
    attach: createIdEntityHandler(stockItemRecord.load)(
      formGuardAt(attachDestination),
    )((item, _session, form) =>
      runLinkAttachForm({
        attach: (input) => spec.attach(item.id, input),
        form,
        read: spec.read,
        refusals: spec.refusals,
        returnPath: adminPath("stockItem", { id: item.id }),
        successKey: `stock.item.success.${kind}_attached`,
      }),
    ),
    detach: createEntityHandler<
      { id: number } & Record<Param, number>,
      StockItem
    >(({ id }) => stockItemRecord.load(id))(formGuardAt(detachDestination))(
      async (item, _session, form, _request, params) => {
        const childId = params[param as Param];
        return itemLinkActionResponse(
          spec.refusals,
          spec.detachReturnPath(item, form, childId),
          spec.detachSuccessKey?.(form) ??
            `stock.item.success.${kind}_detached`,
          await spec.detach(item.id, childId),
        );
      },
    ),
  };
};

const readListingLinkForm = readLinkTargetForm("listingId", "listing_missing");

const accessoryHandlers = itemLinkHandlers("accessory", {
  attach: attachStockItemAccessory,
  detach: kitLinkOps.detach,
  detachReturnPath: (item, form, accessoryId) =>
    adminPath("stockItem", {
      id: form.getString("from") === "accessory" ? accessoryId : item.id,
    }),
  read: readAttachAccessoryForm,
  refusals: stockItemAccessoryRefusals,
});

const listingHandlers = itemLinkHandlers("listing", {
  attach: (stockItemId, { id, quantityRequired }) =>
    itemListingLinks.attach(stockItemId, id, quantityRequired),
  detach: itemListingLinks.ops.detach,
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

const applyAllocationTransition = async (
  event: StockAllocationEvent,
  targets: readonly AllocationTransitionTarget[],
  returnTo: string,
): Promise<Response> => {
  const moved = await transitionStockAllocations({ event, targets });
  if (!moved.ok) {
    return redirect(
      returnTo,
      stockAllocationRefusals.message(moved.error.code),
      false,
    );
  }
  const warning = formatAllocationWarnings(moved.value.warnings);
  const base = t(`stock.allocation.success.${event}`);
  return redirect(returnTo, warning ? `${base} ${warning}` : base, true);
};

const allocationTransitionRoute =
  (
    destination: "stockAllocationMarkLost" | "stockAllocationTransition",
    returnField: string,
    parse: (
      form: FormParams,
      params: RouteParams,
    ) => Result<
      {
        readonly event: StockAllocationEvent;
        readonly targets: readonly AllocationTransitionTarget[];
      },
      unknown
    >,
  ) =>
  (request: Request, params: RouteParams): Promise<Response> =>
    formGuardAt(destination)(request, (_session, form) => {
      const returnTo =
        adminReturnPath(form.getString(returnField)) ??
        adminPath("stockItems", {});
      const read = parse(form, params);
      if (!read.ok) {
        return Promise.resolve(
          redirect(
            returnTo,
            t("stock.allocation.error.invalid_request"),
            false,
          ),
        );
      }
      return applyAllocationTransition(
        read.value.event,
        read.value.targets,
        returnTo,
      );
    });

/** Handle single or bulk allocation transitions posted from item Overview or
 *  attendee Stock tabs (`POST /admin/stock/allocations/transition`). */
const handleAllocationTransition = allocationTransitionRoute(
  "stockAllocationTransition",
  "returnTo",
  (form) => readAllocationTransitionForm(form),
);

/** Render the confirmation page before marking a checked-out allocation lost. */
const handleAllocationMarkLostGet = (
  request: Request,
  params: RouteParams,
): Promise<Response> =>
  pageGuardAt("stockAllocationMarkLost")(request, async (session) => {
    const row = await getStockAllocationForConfirm(params.id as number);
    if (row === null) return notFoundResponse();
    const rawReturn = new URL(request.url).searchParams.get("return_url") ?? "";
    const returnTo =
      adminReturnPath(rawReturn) ??
      adminPath("stockItem", { id: row.stockItemId });
    if (row.status !== "checked_out") {
      return redirect(
        returnTo,
        t("stock.allocation.mark_lost_not_checked_out"),
        false,
      );
    }
    return htmlResponse(stockAllocationMarkLostPage(row, session, returnTo));
  });

/** Commit `mark_lost` from its confirmation page. */
const handleAllocationMarkLostPost = allocationTransitionRoute(
  "stockAllocationMarkLost",
  "returnUrl",
  (form, params) => {
    const revision = formRevisionOrNull(form);
    return revision === null
      ? { error: "invalid", ok: false }
      : {
          ok: true,
          value: {
            event: "mark_lost",
            targets: [{ id: params.id as number, revision }],
          },
        };
  },
);

export const adminHandlers = defineAdminRoutes({
  ...stockRecordRoutes({
    pages,
    record: stockItemRecord,
    status: stockItemStatus,
    tabs: stockItemPage,
  }),
  ...itemExtras.routes,
  ...destinationRoutes({
    stockAllocationMarkLost: {
      get: handleAllocationMarkLostGet,
      post: handleAllocationMarkLostPost,
    },
    stockAllocationTransition: { post: handleAllocationTransition },
    stockItemAccessoryAttach: { post: accessoryHandlers.attach },
    stockItemAccessoryDetach: { post: accessoryHandlers.detach },
    stockItemListingAttach: { post: listingHandlers.attach },
    stockItemListingDetach: { post: listingHandlers.detach },
    stockItems: { get: handleStockItemsListGet },
  }),
});

/** Stock item pages, status changes, and relationship commands. */

import { pick } from "@std/collections/pick";
import { tables } from "#db/select/tables.ts";
import { attachStockItemAccessory, kitLinkOps } from "#db/stock/accessories.ts";
import {
  getStockAllocationForConfirm,
  getStockAllocationItemId,
} from "#db/stock/allocation-reads.ts";
import { commitReviewedStockAssignment } from "#db/stock/allocations.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import { stockItemOverviewData } from "#db/stock/item-reads.ts";
import {
  stockItemChoices,
  updateStockItemWithImpact,
} from "#db/stock/items.ts";
import {
  getStockFilterChoices,
  listedStockItems,
  parseStockRequestFilters,
  queryFilteredStockItems,
} from "#db/stock/query.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { loadTransferHoldView } from "#db/stock/transfer-hold-reads.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import {
  formReturnPath,
  returnPathFromQuery,
} from "#routes/admin/login-return.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";
import { applyFlash } from "#routes/csrf.ts";
import {
  createIdEntityHandler,
  type IdParam,
  orNotFound,
} from "#routes/entity.ts";
import {
  errorRedirect,
  htmlResponse,
  notFoundResponse,
  redirect,
} from "#routes/response.ts";
import {
  authResponsePageAt,
  formGuardAt,
  gatedPostAt,
  pageGuardAt,
} from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { checkedValues } from "#shared/forms/validation.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { formatAllocateError } from "#shared/records/stock-allocations.ts";
import {
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
  stockItemRecord,
  stockItemRefusals,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { readAttachAccessoryForm } from "#shared/stock/accessories.ts";
import {
  readAllocationTransitionForm,
  readTransferHoldForm,
} from "#shared/stock/allocation-wire.ts";
import { isCatalogImpactRefusal } from "#shared/stock/catalog-impact.ts";
import { formRevisionOrNull } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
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
import {
  stockItemTransferHoldPage,
  transferHoldReviewHref,
} from "#templates/admin/stock/transfer-hold.tsx";
import { submittedValueProps } from "./entity-write-tab.ts";
import { recordEditPage } from "./record-edit-page.ts";
import { revisionForm } from "./stock-form-input.ts";
import {
  catalogImpactHtmlResponse,
  formConfirmImpact,
} from "./stock-impact-response.ts";
import {
  applyAllocationTransitionRedirect,
  parentLinkHandlers,
  parentListingLinkHandlers,
  probeEntityId,
} from "./stock-link-actions.ts";
import { stockRecordExtras } from "./stock-record-extras.ts";
import { stockRecordRoutes } from "./stock-status.ts";

const itemExtras = stockRecordExtras("stock_item", stockItemRecord.load);

const stockItemPage = recordEditPage(stockItemRecord, {
  ...itemExtras.pageConfig,
  edit: async (item, _ctx, rejected) =>
    StockItemEditPanel({
      choices: await stockItemChoices(item.id),
      item,
      ...submittedValueProps(rejected),
    }),
  overview: async (item) =>
    StockItemOverviewPanel(
      item,
      await stockItemOverviewData(
        item,
        !isReadOnly(),
        requireRequestPrivateKey,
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

const handleStockItemsListGet = authResponsePageAt("stockItems")(
  async (session, request, flash) => {
    const { rows, status, view } = await stockItemListContent(request);
    return htmlResponse(
      stockItemListPage(rows, view, session, flash.success, flash.error),
      status,
    );
  },
);

const itemForm = revisionForm(STOCK_SYSTEM.fields.item, getStockItemForm);

const pages = recordPages(stockItemRecord, {
  ...itemForm,
  renderDelete: stockItemDeletePage,
  renderEditError: stockItemPage.renderEditError,
  renderNew: async (...args) =>
    stockItemNewPage(await stockItemChoices())(...args),
});

const stockItemExists = stockRowExistsPrimary(tables.stock_items);

/** Handle stock item edits and show affected orders before a pool change. */
const handleStockItemEditPost = (
  request: Request,
  { id }: IdParam,
): Promise<Response> =>
  formGuardAt("stockItemEdit")(request, async (session, form) => {
    const checked = checkedValues(itemForm.form.validate(form));
    if (!checked.ok) {
      return stockItemPage.renderEditError(id, session, form, checked.error);
    }
    const input = {
      ...itemForm.toInput(checked.value, form),
      confirmImpact: formConfirmImpact(form),
    };
    const saved = await updateStockItemWithImpact(
      id,
      input.expectedRevision,
      () => Promise.resolve(input),
    );
    if (saved.ok) {
      return redirect(
        adminPath("stockItem", { id }),
        `${stockItemRecord.activityName} updated`,
        true,
      );
    }
    if (isCatalogImpactRefusal(saved.error)) {
      return catalogImpactHtmlResponse({
        action: adminPath("stockItemEdit", { id }),
        cancelHref: adminPath("stockItem", { id }),
        form,
        impact: saved.error.impact,
        route: "stockItem",
        session,
      });
    }
    if (saved.error === "notFound") return notFoundResponse();
    return stockItemPage.renderEditError(
      id,
      session,
      form,
      stockItemRefusals.message(saved.error),
    );
  });

const accessoryHandlers = parentLinkHandlers({
  attach: (parentId, input, confirmImpact) =>
    attachStockItemAccessory(parentId, { ...input, confirmImpact }),
  attachAction: (id) => adminPath("stockItemAccessoryAttach", { id }),
  attachDestination: "stockItemAccessoryAttach",
  attachSuccessKey: "stock.item.success.accessory_attached",
  detach: kitLinkOps.detach,
  detachAction: (id, accessoryId) =>
    adminPath("stockItemAccessoryDetach", { accessoryId, id }),
  detachDestination: "stockItemAccessoryDetach",
  detachReturnPath: (itemId, form, accessoryId) =>
    adminPath("stockItem", {
      id: form.getString("from") === "accessory" ? accessoryId : itemId,
    }),
  detachSuccessKey: () => "stock.item.success.accessory_detached",
  exists: stockItemExists,
  param: "accessoryId",
  parentPath: (id) => adminPath("stockItem", { id }),
  parentRoute: "stockItem",
  read: readAttachAccessoryForm,
  refusals: stockItemAccessoryRefusals,
});

const listingHandlers = parentListingLinkHandlers("item", {
  exists: stockItemExists,
  links: itemListingLinks,
  refusals: stockItemListingRefusals,
});

const invalidAllocationRedirect = (returnTo: string): Promise<Response> =>
  Promise.resolve(
    errorRedirect(returnTo, t("stock.allocation.error.invalid_request")),
  );

/** Handle single or bulk allocation transitions posted from item Overview or
 *  attendee Stock tabs (`POST /admin/stock/allocations/transition`). */
const handleAllocationTransition = gatedPostAt("stockAllocationTransition")(
  (_session, form) => {
    const returnTo = formReturnPath(
      form,
      "returnTo",
      adminPath("stockItems", {}),
    );
    const read = readAllocationTransitionForm(form);
    return read.ok
      ? applyAllocationTransitionRedirect(read.value, returnTo)
      : invalidAllocationRedirect(returnTo);
  },
);

/** Render the confirmation page before marking a checked-out allocation lost. */
const handleAllocationMarkLostGet = createIdEntityHandler(
  getStockAllocationForConfirm,
)(pageGuardAt("stockAllocationMarkLost"))((row, session, request) => {
  const returnTo =
    returnPathFromQuery(request) ??
    adminPath("stockItem", { id: row.stockItemId });
  return Promise.resolve(
    row.status !== "checked_out"
      ? errorRedirect(returnTo, t("stock.allocation.mark_lost_not_checked_out"))
      : htmlResponse(stockAllocationMarkLostPage(row, session, returnTo)),
  );
});

const itemReturnUrl = (
  form: { getString(name: string): string },
  id: number,
): string => formReturnPath(form, "returnUrl", adminPath("stockItem", { id }));

/** Commit `mark_lost` from its confirmation page. */
const handleAllocationMarkLostPost = createIdEntityHandler(
  getStockAllocationItemId,
)(formGuardAt("stockAllocationMarkLost"))((row, _session, form) => {
  const returnTo = itemReturnUrl(form, row.stockItemId);
  const revision = formRevisionOrNull(form);
  return revision === null
    ? invalidAllocationRedirect(returnTo)
    : applyAllocationTransitionRedirect(
        { event: "mark_lost", targets: [{ id: row.id, revision }] },
        returnTo,
      );
});

/** Render the order-picker or confirmation screen for transferring a manual
 *  hold on one stock item to a named customer order. */
const handleItemTransferHoldGet = (
  request: Request,
  { id }: IdParam,
): Promise<Response> =>
  pageGuardAt("stockItemTransferHold")(request, (session) => {
    const params = new URL(request.url).searchParams;
    const returnTo =
      returnPathFromQuery(request) ?? adminPath("stockItem", { id });
    const flash = applyFlash(request);
    const attendeeId = parsePositiveInt(params.get("attendeeId") ?? "");
    const listingAttendeeId = parsePositiveInt(
      params.get("listingAttendeeId") ?? "",
    );
    const target =
      attendeeId !== null && listingAttendeeId !== null
        ? { attendeeId, listingAttendeeId }
        : null;
    return orNotFound(
      loadTransferHoldView(id, target, requireRequestPrivateKey),
      (loaded) => {
        if (!loaded.item.manualHold) {
          return errorRedirect(
            returnTo,
            t("stock.allocation.error.not_manual_hold"),
          );
        }
        const shared = {
          error: flash.error,
          item: loaded.item,
          returnTo,
          session,
        };
        if (loaded.kind === "confirm") {
          return loaded.booking === null
            ? errorRedirect(
                returnTo,
                t("stock.allocation.error.booking_missing"),
              )
            : htmlResponse(
                stockItemTransferHoldPage({
                  ...shared,
                  booking: loaded.booking,
                  idempotencyKey: crypto.randomUUID(),
                  kind: "confirm",
                }),
              );
        }
        return htmlResponse(
          stockItemTransferHoldPage({
            ...shared,
            bookings: loaded.bookings,
            kind: "pick",
          }),
        );
      },
    );
  });

const transferReviewReturnPath = (
  itemId: number,
  attendeeId: number | null,
  listingAttendeeId: number | null,
  returnTo: string,
): string =>
  attendeeId !== null && listingAttendeeId !== null
    ? transferHoldReviewHref({
        attendeeId,
        itemId,
        listingAttendeeId,
        returnTo,
      })
    : returnTo;

/** Commit an atomic manual-hold transfer from its confirmation page. */
const handleItemTransferHoldPost = createIdEntityHandler(
  probeEntityId(stockItemExists),
)(formGuardAt("stockItemTransferHold"))(async (id, _session, form) => {
  const returnTo = itemReturnUrl(form, id);
  const reviewPath = transferReviewReturnPath(
    id,
    parsePositiveInt(form.getString("attendeeId")),
    parsePositiveInt(form.getString("listingAttendeeId")),
    returnTo,
  );
  const parsed = readTransferHoldForm(form, id);
  if (!parsed.ok) {
    const key =
      parsed.error === "quantity_invalid"
        ? "stock.kit.quantity_invalid"
        : "stock.allocation.error.invalid_request";
    return errorRedirect(reviewPath, t(key));
  }
  const result = await commitReviewedStockAssignment(parsed.value);
  if (!result.ok) {
    const target =
      result.error.code === "not_manual_hold" ||
      result.error.code === "booking_missing"
        ? returnTo
        : reviewPath;
    return errorRedirect(target, formatAllocateError(result.error));
  }
  return redirect(returnTo, t("stock.allocation.success.transferred"), true);
});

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
    stockItemEdit: { post: handleStockItemEditPost },
    stockItemListingAttach: { post: listingHandlers.attach },
    stockItemListingDetach: { post: listingHandlers.detach },
    stockItems: { get: handleStockItemsListGet },
    stockItemTransferHold: {
      get: handleItemTransferHoldGet,
      post: handleItemTransferHoldPost,
    },
  }),
});

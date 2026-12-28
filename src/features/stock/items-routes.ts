/** Stock item pages, status changes, and relationship commands. */

import { pick } from "@std/collections/pick";
import * as v from "valibot";
import { readPart } from "#db/fill-together.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { attachStockItemAccessory, kitLinkOps } from "#db/stock/accessories.ts";
import {
  createStockHold,
  releaseStockHold,
  reviewStockHold,
} from "#db/stock/holds.ts";
import {
  type StockItemChoices,
  stockItemChoicesPart,
} from "#db/stock/item-choices.ts";
import type { StockItem } from "#db/stock/items.ts";
import {
  getStockFilterChoices,
  listedStockItems,
  parseStockRequestFilters,
  queryFilteredStockItems,
} from "#db/stock/query.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { panelPart } from "#features/admin/entity-pages.ts";
import { submittedValueProps } from "#features/admin/entity-write-tab.ts";
import { recordEditPage } from "#features/admin/record-edit-page.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#features/admin/route-tables.ts";
import { applyFlash } from "#features/csrf.ts";
import { createIdEntityHandler } from "#features/entity.ts";
import {
  errorRedirect,
  htmlResponse,
  infoRedirect,
  redirect,
} from "#features/response.ts";
import {
  featureRoutes,
  formGuardAt,
  pageGuardAt,
} from "#features/route-gates.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { maxLengthMessage } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { readAttachAccessoryForm } from "#shared/stock/accessories.ts";
import { CreateStockHoldBodySchema } from "#shared/stock/hold-wire.ts";
import { holdState, type StockHoldFailure } from "#shared/stock/holds.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { revisionForm, singleFields } from "./form-input.ts";
import { stockHoldReview } from "./holds.tsx";
import {
  stockHoldFailureDetails,
  stockHoldRefusals,
  stockItemAccessoryRefusals,
  stockItemRecord,
  stockItemStatus,
} from "./items-record.ts";
import {
  getStockItemForm,
  StockItemEditPanel,
  type StockItemListRow,
  type StockItemListView,
  StockItemOverviewPanel,
  stockItemDeletePage,
  stockItemListPage,
  stockItemNewPage,
} from "./items-templates.tsx";
import { itemListingForms, stockLinkHandlers } from "./link-actions.ts";
import { stockRecordExtras } from "./record-extras.ts";
import { stockRecordRoutes } from "./status.ts";

const itemExtras = stockRecordExtras("stock_item", stockItemRecord.load);

import { stockItemOverviewPart } from "#db/stock/item-overview.ts";

const overviewPanel = (error?: string) =>
  panelPart(
    (id: number) => stockItemOverviewPart(id, !isReadOnly()),
    (overview, item: StockItem) =>
      StockItemOverviewPanel(
        item,
        STOCK_ITEM_MACHINE.deletable(item)
          ? { ...overview, attachableChoices: [], attachableListings: [] }
          : overview,
        error,
      ),
  );

const stockItemPage = recordEditPage(stockItemRecord, {
  ...itemExtras.pageConfig,
  edit: {
    part: (rejected) =>
      panelPart<StockItem, StockItemChoices>(
        (id) => stockItemChoicesPart(id),
        (choices, item) =>
          StockItemEditPanel({
            choices,
            item,
            ...submittedValueProps(rejected),
          }),
      ),
  },
  overview: overviewPanel(),
});

const holdFields = { csrfToken: v.string(), revision: PositiveIntSchema };
const createForm = v.strictObject({
  ...holdFields,
  heldFor: CreateStockHoldBodySchema.entries.held_for,
  idempotencyKey: CreateStockHoldBodySchema.entries.idempotency_key,
  intent: v.picklist(["review", "create"]),
  lastDay: CreateStockHoldBodySchema.entries.last_day,
  quantity: v.pipe(
    PositiveIntSchema,
    CreateStockHoldBodySchema.entries.quantity,
  ),
});
const releaseForm = v.strictObject({
  ...holdFields,
  holdId: PositiveIntSchema,
});

// Review and confirmation each read the item with its current holds.
const holdAction = createIdEntityHandler((id) => Promise.resolve(id));

const placeHold = holdAction(formGuardAt("stockItemHold"))(
  async (stockItemId, session, form) => {
    const reject = (failure: StockHoldFailure, message?: string) => {
      const { code, error } = stockHoldFailureDetails(failure);
      return stockItemPage.renderPage(session, stockItemId, "", {
        panel: overviewPanel(message ?? error),
        status: stockHoldRefusals.status(code),
      });
    };
    const parsed = v.safeParse(createForm, singleFields(form));
    if (!parsed.success) {
      return reject(
        "hold_invalid",
        parsed.issues[0].type === "max_length"
          ? maxLengthMessage(t("stock.hold.held_for"), MAX_INPUT_LENGTH)
          : undefined,
      );
    }
    const { heldFor, idempotencyKey, intent, lastDay, quantity, revision } =
      parsed.output;
    const claim = {
      heldFor,
      idempotencyKey,
      lastDay,
      quantity,
      revision,
      stockItemId,
    };
    if (intent === "review") {
      const review = await reviewStockHold(claim);
      if (!review.ok) return reject(review.error);
      return stockItemPage.renderPage(session, stockItemId, "", {
        panel: () => Promise.resolve(stockHoldReview(claim, review.value)),
      });
    }
    const result = await createStockHold(claim);
    if (!result.ok) return reject(result.error);
    const { hold, replayed } = result.value;
    const target = adminPath("stockItem", { id: stockItemId });
    if (!replayed)
      return redirect(target, t("stock.hold.created", { id: hold.id }), true);
    const state = holdState(hold, todayDateInTz(settingsRead.timezone));
    return infoRedirect(
      target,
      t(`stock.hold.replay.${state}`, {
        id: hold.id,
        reservation: String(hold.allocationId),
      }),
    );
  },
);

const itemExists = stockRowExistsPrimary(tables.stock_items);
const releaseAction = createIdEntityHandler(async (id) =>
  (await itemExists(id)) ? id : null,
);
const releaseHold = releaseAction(formGuardAt("stockItemHoldRelease"))(
  async (stockItemId, _session, form) => {
    const target = adminPath("stockItem", { id: stockItemId });
    const parsed = v.safeParse(releaseForm, singleFields(form));
    if (!parsed.success)
      return errorRedirect(target, stockHoldRefusals.message("stale"));
    const { holdId, revision } = parsed.output;
    const result = await releaseStockHold({ holdId, revision, stockItemId });
    return result.ok
      ? redirect(target, t("stock.hold.released", { id: holdId }), true)
      : errorRedirect(target, stockHoldRefusals.message(result.error));
  },
);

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
    stockItemNewPage(await readPart(stockItemChoicesPart()))(...args),
});

const accessoryHandlers = stockLinkHandlers("stockItem", "accessoryId", {
  attach: attachStockItemAccessory,
  attachDestination: "stockItemAccessoryAttach",
  detach: kitLinkOps.detach,
  detachDestination: "stockItemAccessoryDetach",
  detached: (id, from, accessoryId) => [
    adminPath("stockItem", { id: from === "accessory" ? accessoryId : id }),
    "stock.item.success.accessory_detached",
  ],
  load: stockItemRecord.load,
  read: readAttachAccessoryForm,
  refusals: stockItemAccessoryRefusals,
  successKey: "stock.item.success.accessory_attached",
});

const stockItemRoutes = defineAdminRoutes({
  ...stockRecordRoutes({
    pages,
    record: stockItemRecord,
    status: stockItemStatus,
    tabs: stockItemPage,
  }),
  ...itemExtras.routes,
  ...destinationRoutes({
    stockItemAccessoryAttach: { post: accessoryHandlers.attach },
    stockItemAccessoryDetach: { post: accessoryHandlers.detach },
    stockItemHold: { post: placeHold },
    stockItemHoldRelease: { post: releaseHold },
    stockItemListingAttach: { post: itemListingForms.attach },
    stockItemListingDetach: { post: itemListingForms.detach },
    stockItems: { get: handleStockItemsListGet },
  }),
});

export const adminHandlers = featureRoutes("warehouse", stockItemRoutes);

/** Stock item pages, status changes, and relationship commands. */

import { pick } from "@std/collections/pick";
import * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { attachStockItemAccessory, kitLinkOps } from "#db/stock/accessories.ts";
import {
  createStockHold,
  releaseStockHold,
  reviewStockHold,
} from "#db/stock/holds.ts";
import { stockItemChoices } from "#db/stock/item-choices.ts";
import {
  attachStockItemListing,
  listingLinkOps,
} from "#db/stock/item-listings.ts";
import { type StockItem, stockItemOverviewData } from "#db/stock/items.ts";
import {
  getStockFilterChoices,
  listedStockItems,
  parseStockRequestFilters,
  queryFilteredStockItems,
} from "#db/stock/query.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";
import { applyFlash } from "#routes/csrf.ts";
import { createEntityHandler, createIdEntityHandler } from "#routes/entity.ts";
import {
  errorRedirect,
  htmlResponse,
  infoRedirect,
  redirect,
} from "#routes/response.ts";
import { formGuardAt, pageGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import {
  stockHoldFailureDetails,
  stockHoldRefusals,
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import type { Result } from "#shared/result.ts";
import { readAttachAccessoryForm } from "#shared/stock/accessories.ts";
import { CreateStockHoldBodySchema } from "#shared/stock/hold-wire.ts";
import { holdState, type StockHoldFailure } from "#shared/stock/holds.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { stockHoldReview } from "#templates/admin/stock/holds.tsx";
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

const overviewPanel = (error?: string) => async (item: StockItem) =>
  StockItemOverviewPanel(
    item,
    await stockItemOverviewData(item, !isReadOnly()),
    error,
  );

const stockItemPage = recordEditPage(stockItemRecord, {
  ...itemExtras.pageConfig,
  edit: async (item, _ctx, rejected) =>
    StockItemEditPanel({
      choices: await stockItemChoices(),
      item,
      ...submittedValueProps(rejected),
    }),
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

const singleFields = (form: FormParams) => {
  const fields = Object.fromEntries(form);
  return form.size === Object.keys(fields).length ? fields : null;
};

// Review and confirmation each read the item with its current holds.
const holdAction = createIdEntityHandler((id) =>
  Promise.resolve(settingsRead.features.warehouse ? id : null),
);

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
          ? t("fields.validation.max_length", {
              label: t("stock.hold.held_for"),
              max: MAX_INPUT_LENGTH,
            })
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
      t(`stock.hold.replay.${state}`, { id: hold.id }),
    );
  },
);

const itemExists = stockRowExistsPrimary(tables.stock_items);
const releaseAction = createIdEntityHandler(async (id) =>
  settingsRead.features.warehouse && (await itemExists(id)) ? id : null,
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
  ...destinationRoutes({
    stockItemAccessoryAttach: { post: accessoryHandlers.attach },
    stockItemAccessoryDetach: { post: accessoryHandlers.detach },
    stockItemHold: { post: placeHold },
    stockItemHoldRelease: { post: releaseHold },
    stockItemListingAttach: { post: listingHandlers.attach },
    stockItemListingDetach: { post: listingHandlers.detach },
    stockItems: { get: handleStockItemsListGet },
  }),
});

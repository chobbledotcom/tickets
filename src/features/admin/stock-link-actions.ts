/**
 * Shared response helpers for stock item link forms (accessories and listings)
 * and the listing-side Stock tab attach handler (`POST /admin/listing/:id/stock`).
 */

import { queryOnePrimary } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import {
  type TransitionAllocationsInput,
  transitionStockAllocations,
} from "#db/stock/allocation-transitions.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import type { ListingLinkWrite } from "#db/stock/listing-links.ts";
import { poolListingLinks } from "#db/stock/pools.ts";
import { t } from "#i18n";
import { createIdEntityHandler } from "#routes/entity.ts";
import { errorRedirect, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { type AdminDestinationId, adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  formatAllocationWarnings,
  stockAllocationRefusals,
} from "#shared/records/stock-allocations.ts";
import { stockItemListingRefusals } from "#shared/records/stock-items.ts";
import { stockPoolListingRefusals } from "#shared/records/stock-pools.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { pageRefusalResponse } from "#shared/rest/record-failure.ts";
import type { Result } from "#shared/result.ts";
import type { StockAllocationFailure } from "#shared/stock/allocations.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";

/** Wrap a boolean primary existence probe as an `EntityLoader<number>` so POST
 *  routes return 404 before form validation without decrypting any columns. */
export const probeEntityId =
  (exists: (id: number) => Promise<boolean>) =>
  async (id: number): Promise<number | null> =>
    (await exists(id)) ? id : null;

const LINK_FORM_ERRORS = {
  accessory_missing: "stock.item.error.accessory_missing",
  item_missing: "stock.listing_stock.item_missing",
  listing_missing: "stock.item.error.listing_missing",
  pool_missing: "stock.listing_stock.pool_missing",
  quantity_invalid: "stock.kit.quantity_invalid",
} as const;

type LinkFormError = keyof typeof LINK_FORM_ERRORS;

const readListingLinkForm = readLinkTargetForm("listingId", "listing_missing");

const itemLinkActionResponse = <Failure extends string>(
  refusals: RefusalWords<Failure>,
  returnPath: string,
  successKey: string,
  result: Result<unknown, Failure>,
): Response | Promise<Response> =>
  result.ok
    ? redirect(returnPath, t(successKey), true)
    : pageRefusalResponse(refusals, result.error, returnPath);

type LinkAttachSpec<Input, Failure extends string> = {
  readonly read: (form: FormParams) => Result<Input, LinkFormError>;
  readonly refusals: RefusalWords<Failure>;
};

/** Parse an HTML link attach form, run the write, and answer with a flash
 *  redirect or refusal page back to `returnPath`. */
const runLinkAttachForm = async <Input, Failure extends string>(
  spec: LinkAttachSpec<Input, Failure> & {
    readonly attach: (input: Input) => Promise<Result<unknown, Failure>>;
    readonly form: FormParams;
    readonly returnPath: string;
    readonly successKey: string;
  },
): Promise<Response> => {
  const read = spec.read(spec.form);
  if (!read.ok) {
    return errorRedirect(spec.returnPath, t(LINK_FORM_ERRORS[read.error]));
  }
  return await itemLinkActionResponse(
    spec.refusals,
    spec.returnPath,
    spec.successKey,
    await spec.attach(read.value),
  );
};

/** Build attach and detach HTML POST handlers for a stock parent's child links. */
export const parentLinkHandlers = <
  Param extends string,
  Input,
  Failure extends string,
>(
  spec: LinkAttachSpec<Input, Failure> & {
    readonly attach: (
      parentId: number,
      input: Input,
    ) => Promise<Result<unknown, Failure>>;
    readonly attachDestination: AdminDestinationId;
    readonly attachSuccessKey: string;
    readonly detach: (
      parentId: number,
      childId: number,
    ) => Promise<Result<void, Failure>>;
    readonly detachDestination: AdminDestinationId;
    readonly detachReturnPath: (
      parentId: number,
      form: FormParams,
      childId: number,
    ) => string;
    readonly detachSuccessKey: (form: FormParams) => string;
    readonly exists: (id: number) => Promise<boolean>;
    readonly param: Param;
    readonly parentPath: (id: number) => string;
  },
) => ({
  attach: createIdEntityHandler(probeEntityId(spec.exists))(
    formGuardAt(spec.attachDestination),
  )((parentId, _session, form) =>
    runLinkAttachForm({
      attach: (input) => spec.attach(parentId, input),
      form,
      read: spec.read,
      refusals: spec.refusals,
      returnPath: spec.parentPath(parentId),
      successKey: spec.attachSuccessKey,
    }),
  ),
  detach: (request: Request, params: { id: number } & Record<Param, number>) =>
    formGuardAt(spec.detachDestination)(request, async (_session, form) => {
      const childId = params[spec.param];
      return itemLinkActionResponse(
        spec.refusals,
        spec.detachReturnPath(params.id, form, childId),
        spec.detachSuccessKey(form),
        await spec.detach(params.id, childId),
      );
    }),
});

const LISTING_LINK_STEMS = {
  item: {
    attachDestination: "stockItemListingAttach",
    detachDestination: "stockItemListingDetach",
    listingDetachSuccessKey: "stock.listing_stock.detached",
    parentDestination: "stockItem",
  },
  pool: {
    attachDestination: "stockPoolListingAttach",
    detachDestination: "stockPoolListingDetach",
    listingDetachSuccessKey: "stock.listing_stock.pool_detached",
    parentDestination: "stockPool",
  },
} as const;

/** Build attach and detach POST handlers for stock-item or pool listing links. */
export const parentListingLinkHandlers = <Failure extends string>(
  stem: keyof typeof LISTING_LINK_STEMS,
  spec: {
    readonly exists: (id: number) => Promise<boolean>;
    readonly links: {
      readonly attach: ListingLinkWrite<unknown, Failure>;
      readonly ops: {
        readonly detach: (
          parentId: number,
          listingId: number,
        ) => Promise<Result<void, Failure>>;
      };
    };
    readonly refusals: RefusalWords<Failure>;
  },
) => {
  const routes = LISTING_LINK_STEMS[stem];
  const parentPath = (id: number) =>
    adminPath(routes.parentDestination, { id });
  return parentLinkHandlers({
    attach: (parentId, { id, quantityRequired }) =>
      spec.links.attach(parentId, id, quantityRequired),
    attachDestination: routes.attachDestination,
    attachSuccessKey: `stock.${stem}.success.listing_attached`,
    detach: spec.links.ops.detach,
    detachDestination: routes.detachDestination,
    detachReturnPath: (parentId, form, listingId) =>
      form.getString("from") === "listing"
        ? adminPath("listingStock", { id: listingId })
        : parentPath(parentId),
    detachSuccessKey: (form) =>
      form.getString("from") === "listing"
        ? routes.listingDetachSuccessKey
        : `stock.${stem}.success.listing_detached`,
    exists: spec.exists,
    param: "listingId",
    parentPath,
    read: readListingLinkForm,
    refusals: spec.refusals,
  });
};

/** Transition stock allocations and redirect back with success, warnings,
 *  or refusal flash. */
export const applyAllocationTransitionRedirect = async (
  command: TransitionAllocationsInput,
  returnTo: string,
  errorMessage: (code: StockAllocationFailure) => string = (code) =>
    stockAllocationRefusals.message(code),
): Promise<Response> => {
  const moved = await transitionStockAllocations(command);
  if (!moved.ok) {
    return errorRedirect(returnTo, errorMessage(moved.error.code));
  }
  const warning = formatAllocationWarnings(moved.value.warnings);
  const base = t(`stock.allocation.success.${command.event}`);
  return redirect(returnTo, warning ? `${base} ${warning}` : base, true);
};

const listingExistsPrimary = async (id: number): Promise<boolean> =>
  (await queryOnePrimary(records.listings.byId(id).probe())) !== null;

const listingStockAttachHandler = <Failure extends string>(spec: {
  readonly attach: ListingLinkWrite<unknown, Failure>;
  readonly destination: "listingStock" | "listingStockPoolAttach";
  readonly missingKey: "item_missing" | "pool_missing";
  readonly field: "stockItemId" | "poolId";
  readonly refusals: Pick<RefusalWords<Failure>, "message">;
  readonly successKey: string;
}) => {
  const read = readLinkTargetForm(spec.field, spec.missingKey);
  return createIdEntityHandler(probeEntityId(listingExistsPrimary))(
    formGuardAt(spec.destination),
  )((listingId, _session, form) =>
    runLinkAttachForm({
      attach: ({ id, quantityRequired }) =>
        spec.attach(id, listingId, quantityRequired),
      form,
      read,
      refusals: {
        message: (error) =>
          error === "notFound"
            ? t(LINK_FORM_ERRORS[spec.missingKey])
            : spec.refusals.message(error),
        notFound: "listing_missing" as Failure,
      },
      returnPath: adminPath("listingStock", { id: listingId }),
      successKey: spec.successKey,
    }),
  );
};

/** Attach a stock item to a listing from the listing's Stock tab. */
export const listingStockAttach = listingStockAttachHandler({
  attach: itemListingLinks.attach,
  destination: "listingStock",
  field: "stockItemId",
  missingKey: "item_missing",
  refusals: stockItemListingRefusals,
  successKey: "stock.listing_stock.attached",
});

/** Attach a stock pool to a listing from the listing's Stock tab. */
export const listingStockPoolAttach = listingStockAttachHandler({
  attach: poolListingLinks.attach,
  destination: "listingStockPoolAttach",
  field: "poolId",
  missingKey: "pool_missing",
  refusals: stockPoolListingRefusals,
  successKey: "stock.listing_stock.pool_attached",
});

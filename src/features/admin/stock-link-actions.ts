/**
 * Shared response helpers for stock item link forms (accessories and listings)
 * and the listing-side Stock tab attach handler (`POST /admin/listing/:id/stock`).
 */

import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { attachStockItemListing } from "#db/stock/item-listings.ts";
import { poolListingLinks } from "#db/stock/pools.ts";
import { t } from "#i18n";
import { createIdEntityHandler } from "#routes/entity.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { stockItemListingRefusals } from "#shared/records/stock-items.ts";
import { stockPoolListingRefusals } from "#shared/records/stock-pools.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import type { Result } from "#shared/result.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const LINK_FORM_ERRORS = {
  accessory_missing: "stock.item.error.accessory_missing",
  item_missing: "stock.listing_stock.item_missing",
  listing_missing: "stock.item.error.listing_missing",
  pool_missing: "stock.listing_stock.pool_missing",
  quantity_invalid: "stock.kit.quantity_invalid",
} as const;

export type LinkFormError = keyof typeof LINK_FORM_ERRORS;

export const itemLinkActionResponse = <Failure extends string>(
  refusals: RefusalWords<Failure>,
  returnPath: string,
  successKey: string,
  result: Result<unknown, Failure>,
): Response | Promise<Response> =>
  result.ok
    ? redirect(returnPath, t(successKey), true)
    : pageFailureResponse(refusalVerdict(refusals, result.error), returnPath);

/** Parse an HTML link attach form, run the write, and answer with a flash
 *  redirect or refusal page back to `returnPath`. */
export const runLinkAttachForm = async <Input, Failure extends string>(spec: {
  readonly attach: (input: Input) => Promise<Result<unknown, Failure>>;
  readonly form: FormParams;
  readonly read: (form: FormParams) => Result<Input, LinkFormError>;
  readonly refusals: RefusalWords<Failure>;
  readonly returnPath: string;
  readonly successKey: string;
}): Promise<Response> => {
  const read = spec.read(spec.form);
  if (!read.ok) {
    return redirect(spec.returnPath, t(LINK_FORM_ERRORS[read.error]), false);
  }
  return await itemLinkActionResponse(
    spec.refusals,
    spec.returnPath,
    spec.successKey,
    await spec.attach(read.value),
  );
};

const readStockItemLinkForm = readLinkTargetForm("stockItemId", "item_missing");
const readStockPoolLinkForm = readLinkTargetForm("poolId", "pool_missing");

const listingStockAttachHandler = <Failure extends string>(spec: {
  readonly attach: (
    targetId: number,
    listingId: number,
    quantityRequired: number,
  ) => Promise<Result<unknown, Failure>>;
  readonly destination: "listingStock" | "listingStockPoolAttach";
  readonly missingKey: keyof typeof LINK_FORM_ERRORS;
  readonly read: (
    form: FormParams,
  ) => Result<
    { readonly id: number; readonly quantityRequired: number },
    LinkFormError
  >;
  readonly refusals: Pick<RefusalWords<Failure>, "message">;
  readonly successKey: string;
}) =>
  createIdEntityHandler(records.listings.find)(formGuardAt(spec.destination))(
    (listing, _session, form) =>
      warehouseFeatureGate(() =>
        runLinkAttachForm({
          attach: ({ id, quantityRequired }) =>
            spec.attach(id, listing.id, quantityRequired),
          form,
          read: spec.read,
          refusals: {
            message: (error) =>
              error === "notFound"
                ? t(LINK_FORM_ERRORS[spec.missingKey])
                : spec.refusals.message(error),
            notFound: "listing_missing" as Failure,
          },
          returnPath: adminPath("listingStock", { id: listing.id }),
          successKey: spec.successKey,
        }),
      ),
  );

/** Run `run` when the warehouse feature is enabled. Otherwise answer 404. */
export const warehouseFeatureGate = (
  run: () => Response | Promise<Response>,
): Response | Promise<Response> =>
  settingsRead.features[STOCK_SYSTEM.feature] ? run() : notFoundResponse();

/** Run a CSRF- and role-checked warehouse POST handler only when stock is enabled. */
export const warehouseFormGuardAt =
  (destination: Parameters<typeof formGuardAt>[0]) =>
  (
    request: Request,
    run: Parameters<ReturnType<typeof formGuardAt>>[1],
  ): Promise<Response> =>
    formGuardAt(destination)(request, (session, form) =>
      warehouseFeatureGate(() => run(session, form)),
    );

/** Attach a stock item to a listing from the listing's Stock tab. */
export const listingStockAttach = listingStockAttachHandler({
  attach: attachStockItemListing,
  destination: "listingStock",
  missingKey: "item_missing",
  read: readStockItemLinkForm,
  refusals: stockItemListingRefusals,
  successKey: "stock.listing_stock.attached",
});

/** Attach a stock pool to a listing from the listing's Stock tab. */
export const listingStockPoolAttach = listingStockAttachHandler({
  attach: poolListingLinks.attach,
  destination: "listingStockPoolAttach",
  missingKey: "pool_missing",
  read: readStockPoolLinkForm,
  refusals: stockPoolListingRefusals,
  successKey: "stock.listing_stock.pool_attached",
});

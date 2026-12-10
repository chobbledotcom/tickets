/**
 * Shared response helpers for stock item link forms (accessories and listings)
 * and the listing-side Stock tab attach handler (`POST /admin/listing/:id/stock`).
 */

import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { attachStockItemListing } from "#db/stock/item-listings.ts";
import { t } from "#i18n";
import { createIdEntityHandler } from "#routes/entity.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { stockItemListingRefusals } from "#shared/records/stock-items.ts";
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

/** Attach a stock item to a listing from the listing's Stock tab. */
export const listingStockAttach = createIdEntityHandler(records.listings.find)(
  formGuardAt("listingStock"),
)(async (listing, _session, form) => {
  if (!settingsRead.features[STOCK_SYSTEM.feature]) return notFoundResponse();
  return await runLinkAttachForm({
    attach: ({ id, quantityRequired }) =>
      attachStockItemListing(id, listing.id, quantityRequired),
    form,
    read: readStockItemLinkForm,
    refusals: {
      message: (error) =>
        error === "notFound"
          ? t(LINK_FORM_ERRORS.item_missing)
          : stockItemListingRefusals.message(error),
      notFound: "listing_missing",
    },
    returnPath: adminPath("listingStock", { id: listing.id }),
    successKey: "stock.listing_stock.attached",
  });
});

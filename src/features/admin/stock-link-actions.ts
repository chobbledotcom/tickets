/** Stock links can change from either record page. */

import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import type { ListingWrite } from "#db/stock/listing-links.ts";
import { poolListingLinks } from "#db/stock/pool-listings.ts";
import { t } from "#i18n";
import {
  createEntityHandler,
  createIdEntityHandler,
  type EntityLoader,
  type IdParam,
} from "#routes/entity.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { type AdminDestinationId, adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  stockItemListingRefusals,
  stockItemRecord,
} from "#shared/records/stock-items.ts";
import {
  stockPoolListingRefusals,
  stockPoolRecord,
} from "#shared/records/stock-pools.ts";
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
  pool_missing: "stock.item.error.pool_missing",
  quantity_invalid: "stock.kit.quantity_invalid",
} as const;

type LinkFormError = keyof typeof LINK_FORM_ERRORS;

const linkActionResponse = <Failure extends string>(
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
const runLinkAttachForm = async <Input, Failure extends string>(spec: {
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
  return await linkActionResponse(
    spec.refusals,
    spec.returnPath,
    spec.successKey,
    await spec.attach(read.value),
  );
};

export const stockLinkHandlers = <
  Param extends string,
  Input,
  Failure extends string,
>(
  parent: "stockItem" | "stockPool",
  param: Param,
  spec: {
    attach: (id: number, input: Input) => Promise<Result<unknown, Failure>>;
    attachDestination: AdminDestinationId;
    detach: (id: number, childId: number) => Promise<Result<void, Failure>>;
    detachDestination: AdminDestinationId;
    detached: (id: number, from: string, childId: number) => [string, string];
    load: EntityLoader<IdParam>;
    read: (form: FormParams) => Result<Input, LinkFormError>;
    refusals: RefusalWords<Failure>;
    successKey: string;
  },
) => ({
  attach: createIdEntityHandler(spec.load)(formGuardAt(spec.attachDestination))(
    ({ id }, _session, form) =>
      runLinkAttachForm({
        attach: (input) => spec.attach(id, input),
        form,
        read: spec.read,
        refusals: spec.refusals,
        returnPath: adminPath(parent, { id }),
        successKey: spec.successKey,
      }),
  ),
  detach: createEntityHandler<IdParam & Record<Param, number>, IdParam>(
    ({ id }) => spec.load(id),
  )(formGuardAt(spec.detachDestination))(
    async ({ id }, _session, form, _request, params) => {
      const childId = params[param];
      const [path, message] = spec.detached(
        id,
        form.getString("from"),
        childId,
      );
      return linkActionResponse(
        spec.refusals,
        path,
        message,
        await spec.detach(id, childId),
      );
    },
  ),
});

const listingForms = <Failure extends string>(
  parent: "stockItem" | "stockPool",
  record: { load: EntityLoader<IdParam> },
  links: {
    attach: ListingWrite<unknown, Failure | "listing_missing" | "notFound">;
    ops: Pick<typeof itemListingLinks.ops, "detach">;
  },
  refusals: RefusalWords<Failure | "listing_missing" | "notFound">,
) => {
  const spec = LISTING_FORMS[parent];
  const read = readLinkTargetForm(spec.field, spec.missing);
  const fromListing = createIdEntityHandler(records.listings.find)(
    formGuardAt(spec.destination),
  )(async (listing, _session, form) => {
    if (!settingsRead.features[STOCK_SYSTEM.feature]) return notFoundResponse();
    return await runLinkAttachForm({
      attach: ({ id, quantityRequired }) =>
        links.attach(id, listing.id, quantityRequired),
      form,
      read,
      refusals: {
        message: (error: Failure | "listing_missing" | "notFound") =>
          error === "notFound"
            ? t(LINK_FORM_ERRORS[spec.missing])
            : refusals.message(error),
        notFound: "listing_missing",
      },
      returnPath: adminPath("listingStock", { id: listing.id }),
      successKey: spec.attached,
    });
  });
  return {
    fromListing,
    ...stockLinkHandlers(parent, "listingId", {
      attach: (parentId, input: { id: number; quantityRequired: number }) =>
        links.attach(parentId, input.id, input.quantityRequired),
      attachDestination: `${parent}ListingAttach`,
      detach: links.ops.detach,
      detachDestination: `${parent}ListingDetach`,
      detached: (id, from, listingId) =>
        from === "listing"
          ? [adminPath("listingStock", { id: listingId }), spec.detached]
          : [adminPath(parent, { id }), "stock.item.success.listing_detached"],
      load: (id) =>
        settingsRead.features[STOCK_SYSTEM.feature]
          ? record.load(id)
          : Promise.resolve(null),
      read: readLinkTargetForm("listingId", "listing_missing"),
      refusals,
      successKey: "stock.item.success.listing_attached",
    }),
  };
};

const LISTING_FORMS = {
  stockItem: {
    attached: "stock.listing_stock.attached",
    destination: "listingStock",
    detached: "stock.listing_stock.detached",
    field: "stockItemId",
    missing: "item_missing",
  },
  stockPool: {
    attached: "stock.listing_stock.pool_attached",
    destination: "listingStockPoolAttach",
    detached: "stock.listing_stock.pool_detached",
    field: "poolId",
    missing: "pool_missing",
  },
} as const;

export const itemListingForms = listingForms(
  "stockItem",
  stockItemRecord,
  itemListingLinks,
  stockItemListingRefusals,
);

export const poolListingForms = listingForms(
  "stockPool",
  stockPoolRecord,
  poolListingLinks,
  stockPoolListingRefusals,
);

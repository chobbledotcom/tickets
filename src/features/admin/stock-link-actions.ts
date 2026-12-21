/** Stock links can change from either record page. */

import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import type { ListingWrite } from "#db/stock/listing-links.ts";
import { poolListingLinks } from "#db/stock/pool-listings.ts";
import { t } from "#i18n";
import {
  createEntityHandler,
  type EntityLoader,
  type IdParam,
} from "#routes/entity.ts";
import { errorRedirect, htmlResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { parseRequest } from "#routes/url.ts";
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
import { stockLinkVerdict } from "#shared/records/stock-refusals.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import type { Result } from "#shared/result.ts";
import type { LinkResult } from "#shared/stock/catalogue-impact.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { stockImpactPage } from "#templates/admin/stock/impact-confirm.tsx";
import type { AdminSession } from "#types";

const LINK_FORM_ERRORS = {
  accessory_missing: "stock.item.error.accessory_missing",
  item_missing: "stock.listing_stock.item_missing",
  listing_missing: "stock.item.error.listing_missing",
  pool_missing: "stock.item.error.pool_missing",
  quantity_invalid: "stock.kit.quantity_invalid",
} as const;

type LinkFormError = keyof typeof LINK_FORM_ERRORS;

type LinkWrite<Input, Failure extends string> = (
  id: number,
  input: Input,
  confirmImpact?: string,
) => Promise<LinkResult<unknown, Failure>>;

type LinkForm<Failure extends string> = {
  readonly form: FormParams;
  readonly refusals: RefusalWords<Failure>;
  readonly request: Request;
  readonly returnPath: string;
  readonly route: AdminDestinationId;
  readonly session: AdminSession;
  readonly successKey: string;
};

const runLinkAction = async <Failure extends string>(
  spec: LinkForm<Failure>,
  write: (token?: string) => Promise<LinkResult<unknown, Failure>>,
): Promise<Response> => {
  const { form, refusals, request, returnPath, route, session } = spec;
  const result = await write(form.get("confirmImpact") ?? undefined);
  if (result.ok) return redirect(returnPath, t(spec.successKey), true);
  if (typeof result.error === "string") {
    const verdict = stockLinkVerdict(refusals, result.error);
    return pageFailureResponse(verdict, returnPath);
  }
  const page = stockImpactPage({
    action: parseRequest(request).path,
    form,
    impact: result.error,
    returnPath,
    route,
    session,
  });
  return htmlResponse(page, 409);
};

const runLinkAttachForm = async <Input, Failure extends string>(
  spec: LinkForm<Failure> & {
    readonly attach: LinkWrite<Input, Failure>;
    readonly id: number;
    readonly read: (form: FormParams) => Result<Input, LinkFormError>;
  },
): Promise<Response> => {
  const read = spec.read(spec.form);
  if (!read.ok) {
    return errorRedirect(spec.returnPath, t(LINK_FORM_ERRORS[read.error]));
  }
  return await runLinkAction(spec, (token) =>
    spec.attach(spec.id, read.value, token),
  );
};

const stockLinkForm = <Params extends IdParam = IdParam>(
  load: EntityLoader<IdParam>,
  destination: AdminDestinationId,
) =>
  createEntityHandler<Params, IdParam>(({ id }) =>
    settingsRead.features[STOCK_SYSTEM.feature]
      ? load(id)
      : Promise.resolve(null),
  )(formGuardAt(destination));

export const stockLinkHandlers = <
  Param extends string,
  Input,
  Failure extends string,
>(
  parent: "stockItem" | "stockPool",
  param: Param,
  spec: {
    attach: LinkWrite<Input, Failure>;
    attachDestination: AdminDestinationId;
    detach: LinkWrite<number, Failure>;
    detachDestination: AdminDestinationId;
    detached: (id: number, from: string, childId: number) => [string, string];
    load: EntityLoader<IdParam>;
    read: (form: FormParams) => Result<Input, LinkFormError>;
    refusals: RefusalWords<Failure>;
    successKey: string;
  },
) => ({
  attach: stockLinkForm(
    spec.load,
    spec.attachDestination,
  )(({ id }, session, form, request) =>
    runLinkAttachForm({
      attach: spec.attach,
      form,
      id,
      read: spec.read,
      refusals: spec.refusals,
      request,
      returnPath: adminPath(parent, { id }),
      route: spec.attachDestination,
      session,
      successKey: spec.successKey,
    }),
  ),
  detach: stockLinkForm<IdParam & Record<Param, number>>(
    spec.load,
    spec.detachDestination,
  )(({ id }, session, form, request, params) => {
    const childId = params[param];
    const [path, message] = spec.detached(id, form.getString("from"), childId);
    return runLinkAction(
      {
        form,
        refusals: spec.refusals,
        request,
        returnPath: path,
        route: spec.detachDestination,
        session,
        successKey: message,
      },
      (token) => spec.detach(id, childId, token),
    );
  }),
});

const listingForms = <Failure extends string>(
  parent: "stockItem" | "stockPool",
  record: { load: EntityLoader<IdParam> },
  links: {
    attach: ListingWrite<unknown, Failure | "listing_missing" | "notFound">;
    ops: Pick<typeof itemListingLinks.ops, "detach">;
  },
  refusals: Required<RefusalWords<Failure | "listing_missing" | "notFound">>,
) => {
  const spec = LISTING_FORMS[parent];
  const read = readLinkTargetForm(spec.field, spec.missing);
  const listingForm = stockLinkForm(records.listings.find, spec.destination);
  const fromListing = listingForm((listing, session, form, request) =>
    runLinkAttachForm({
      attach: (listingId, { id, quantityRequired }, token) =>
        links.attach(id, listingId, quantityRequired, token),
      form,
      id: listing.id,
      read,
      refusals: {
        message: (error: Failure | "listing_missing" | "notFound") =>
          error === "notFound"
            ? t(LINK_FORM_ERRORS[spec.missing])
            : refusals.message(error),
        notFound: "listing_missing",
        // The listing owns this page. The item or pool is a form choice.
        status: (error) =>
          error === "notFound" ? 422 : refusals.status(error),
      },
      request,
      returnPath: adminPath("listingStock", { id: listing.id }),
      route: spec.destination,
      session,
      successKey: spec.attached,
    }),
  );
  return {
    fromListing,
    ...stockLinkHandlers<
      "listingId",
      { id: number; quantityRequired: number },
      Failure | "listing_missing" | "notFound"
    >(parent, "listingId", {
      attach: (parentId, input, token) =>
        links.attach(parentId, input.id, input.quantityRequired, token),
      attachDestination: `${parent}ListingAttach`,
      detach: links.ops.detach,
      detachDestination: `${parent}ListingDetach`,
      detached: (id, from, listingId) =>
        from === "listing"
          ? [adminPath("listingStock", { id: listingId }), spec.detached]
          : [adminPath(parent, { id }), "stock.item.success.listing_detached"],
      load: record.load,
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

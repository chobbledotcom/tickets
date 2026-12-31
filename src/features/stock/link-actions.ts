/** Stock links can change from either record page. */

import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import type { ListingWrite } from "#db/stock/listing-links.ts";
import { poolListingLinks } from "#db/stock/pool-listings.ts";
import type { AuthSession } from "#features/auth/index.ts";
import {
  createEntityHandler,
  type EntityLoader,
  type IdParam,
} from "#features/http/entity.ts";
import { htmlResponse, redirect } from "#features/http/response.ts";
import type { DestinationGates } from "#features/http/route-gates.ts";
import { parseRequest } from "#features/http/url.ts";
import { t } from "#i18n";
import {
  type AdminDestinationId,
  adminPath,
} from "#shared/admin-surface/index.ts";
import type { FormParams } from "#shared/forms/data.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import type { Result } from "#shared/result.ts";
import type { LinkResult } from "#shared/stock/catalogue-impact.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { AdminSession } from "#types";
import { stockImpactPage } from "./impact-confirm.tsx";
import { stockItemListingRefusals, stockItemRecord } from "./items-record.ts";
import { stockPoolListingRefusals, stockPoolRecord } from "./pools-record.ts";
import { stockLinkVerdict } from "./refusals.ts";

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
    return redirect(spec.returnPath, t(LINK_FORM_ERRORS[read.error]), false);
  }
  return await runLinkAction(spec, (token) =>
    spec.attach(spec.id, read.value, token),
  );
};

const stockLinkForm =
  <Params extends IdParam = IdParam>(load: EntityLoader<IdParam>) =>
  (
    run: (
      route: AdminDestinationId,
      session: AuthSession,
      form: FormParams,
      request: Request,
      params: Params,
    ) => Promise<Response>,
  ) =>
  ({ destination, formGuard }: DestinationGates) =>
    createEntityHandler<Params, IdParam>(({ id }) =>
      settingsRead.features[STOCK_SYSTEM.feature]
        ? load(id)
        : Promise.resolve(null),
    )(formGuard)((_row, session, form, request, params) =>
      run(destination, session, form, request, params),
    );

export const stockLinkHandlers = <
  Param extends string,
  Input,
  Failure extends string,
>(
  parent: "stockItem" | "stockPool",
  param: Param,
  spec: {
    attach: LinkWrite<Input, Failure>;
    detach: LinkWrite<number, Failure>;
    detached: (id: number, from: string, childId: number) => [string, string];
    load: EntityLoader<IdParam>;
    read: (form: FormParams) => Result<Input, LinkFormError>;
    refusals: RefusalWords<Failure>;
    successKey: string;
  },
) => ({
  attach: stockLinkForm(spec.load)((route, session, form, request, { id }) =>
    runLinkAttachForm({
      attach: spec.attach,
      form,
      id,
      read: spec.read,
      refusals: spec.refusals,
      request,
      returnPath: adminPath(parent, { id }),
      route,
      session,
      successKey: spec.successKey,
    }),
  ),
  detach: stockLinkForm<IdParam & Record<Param, number>>(spec.load)(
    (route, session, form, request, params) => {
      const childId = params[param];
      const [returnPath, successKey] = spec.detached(
        params.id,
        form.getString("from"),
        childId,
      );
      return runLinkAction(
        {
          form,
          refusals: spec.refusals,
          request,
          returnPath,
          route,
          session,
          successKey,
        },
        (token) => spec.detach(params.id, childId, token),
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
  const listingForm = stockLinkForm(records.listings.find);
  const fromListing = listingForm((route, session, form, request, listing) =>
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
      },
      request,
      returnPath: adminPath("listingStock", { id: listing.id }),
      route,
      session,
      successKey: spec.attached,
    }),
  );
  return {
    fromListing,
    ...stockLinkHandlers(parent, "listingId", {
      attach: (
        parentId,
        input: { id: number; quantityRequired: number },
        token,
      ) => links.attach(parentId, input.id, input.quantityRequired, token),
      detach: links.ops.detach,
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
    detached: "stock.listing_stock.detached",
    field: "stockItemId",
    missing: "item_missing",
  },
  stockPool: {
    attached: "stock.listing_stock.pool_attached",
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

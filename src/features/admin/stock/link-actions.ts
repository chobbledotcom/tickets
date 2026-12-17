/**
 * Shared response helpers for stock item link forms (accessories and listings)
 * and the listing-side Stock tab attach handler (`POST /admin/listing/:id/stock`).
 */

import { queryOnePrimary } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import {
  type TransitionAllocationsError,
  type TransitionAllocationsInput,
  transitionStockAllocations,
} from "#db/stock/allocations/transitions.ts";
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
  formatAllocateError,
  formatAllocationWarnings,
} from "#shared/records/stock-allocations.ts";
import { stockItemListingRefusals } from "#shared/records/stock-items.ts";
import { stockPoolListingRefusals } from "#shared/records/stock-pools.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { pageRefusalResponse } from "#shared/rest/record-failure.ts";
import type { Result } from "#shared/result.ts";
import {
  type CatalogImpactRefusal,
  isCatalogImpactRefusal,
} from "#shared/stock/forecast/catalog-impact.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";
import type { AdminSession } from "#types";
import {
  catalogImpactHtmlResponse,
  formConfirmImpact,
} from "./impact-response.ts";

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
  result: Result<unknown, Failure | CatalogImpactRefusal>,
  impactContext: {
    readonly action: string;
    readonly form: FormParams;
    readonly route: AdminDestinationId;
    readonly session: AdminSession;
  },
): Response | Promise<Response> => {
  if (result.ok) return redirect(returnPath, t(successKey), true);
  if (isCatalogImpactRefusal(result.error)) {
    return catalogImpactHtmlResponse({
      ...impactContext,
      cancelHref: returnPath,
      impact: result.error.impact,
    });
  }
  return pageRefusalResponse(refusals, result.error, returnPath);
};

type LinkAttachSpec<Input, Failure extends string> = {
  readonly read: (form: FormParams) => Result<Input, LinkFormError>;
  readonly refusals: RefusalWords<Failure>;
};

type LinkMutationOutcome<Failure extends string, Value = unknown> = Promise<
  Result<Value, Failure | CatalogImpactRefusal>
>;

/** Parse an HTML link attach form, run the write, and answer with a flash
 *  redirect, impact confirmation, or refusal page back to `returnPath`. */
const runLinkAttachForm = async <Input, Failure extends string>(
  spec: LinkAttachSpec<Input, Failure> & {
    readonly action: string;
    readonly attach: (
      input: Input,
      confirmImpact: string | undefined,
    ) => LinkMutationOutcome<Failure>;
    readonly form: FormParams;
    readonly returnPath: string;
    readonly route: AdminDestinationId;
    readonly session: AdminSession;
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
    await spec.attach(read.value, formConfirmImpact(spec.form)),
    {
      action: spec.action,
      form: spec.form,
      route: spec.route,
      session: spec.session,
    },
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
      confirmImpact: string | undefined,
    ) => LinkMutationOutcome<Failure>;
    readonly attachAction: (parentId: number) => string;
    readonly attachDestination: AdminDestinationId;
    readonly attachSuccessKey: string;
    readonly detach: (
      parentId: number,
      childId: number,
      confirmImpact: string | undefined,
    ) => LinkMutationOutcome<Failure, void>;
    readonly detachAction: (parentId: number, childId: number) => string;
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
    readonly parentRoute: AdminDestinationId;
  },
) => ({
  attach: createIdEntityHandler(probeEntityId(spec.exists))(
    formGuardAt(spec.attachDestination),
  )((parentId, session, form) =>
    runLinkAttachForm({
      action: spec.attachAction(parentId),
      attach: (input, confirmImpact) =>
        spec.attach(parentId, input, confirmImpact),
      form,
      read: spec.read,
      refusals: spec.refusals,
      returnPath: spec.parentPath(parentId),
      route: spec.parentRoute,
      session,
      successKey: spec.attachSuccessKey,
    }),
  ),
  detach: (request: Request, params: { id: number } & Record<Param, number>) =>
    formGuardAt(spec.detachDestination)(request, async (session, form) => {
      const childId = params[spec.param];
      const returnPath = spec.detachReturnPath(params.id, form, childId);
      return itemLinkActionResponse(
        spec.refusals,
        returnPath,
        spec.detachSuccessKey(form),
        await spec.detach(params.id, childId, formConfirmImpact(form)),
        {
          action: spec.detachAction(params.id, childId),
          form,
          route: spec.parentRoute,
          session,
        },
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
      readonly attach: ListingLinkWrite<
        unknown,
        Failure | CatalogImpactRefusal
      >;
      readonly ops: {
        readonly detach: (
          parentId: number,
          listingId: number,
          confirmImpact?: string | undefined,
        ) => Promise<Result<void, Failure | CatalogImpactRefusal>>;
      };
    };
    readonly refusals: RefusalWords<Failure>;
  },
) => {
  const routes = LISTING_LINK_STEMS[stem];
  const parentPath = (id: number) =>
    adminPath(routes.parentDestination, { id });
  return parentLinkHandlers({
    attach: (parentId, { id, quantityRequired }, confirmImpact) =>
      spec.links.attach(parentId, id, quantityRequired, confirmImpact),
    attachAction: (id) => adminPath(routes.attachDestination, { id }),
    attachDestination: routes.attachDestination,
    attachSuccessKey: `stock.${stem}.success.listing_attached`,
    detach: spec.links.ops.detach,
    detachAction: (id, listingId) =>
      adminPath(routes.detachDestination, { id, listingId }),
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
    parentRoute: routes.parentDestination,
    read: readListingLinkForm,
    refusals: spec.refusals,
  });
};

/** Redirect after a committed stock allocation transition with any warnings. */
export const allocationTransitionSuccessRedirect = (
  event: TransitionAllocationsInput["event"],
  moved: {
    readonly locationOverloads: NonNullable<
      Parameters<typeof formatAllocationWarnings>[1]
    >;
    readonly warnings: Parameters<typeof formatAllocationWarnings>[0];
  },
  returnTo: string,
): Response => {
  const warning = formatAllocationWarnings(
    moved.warnings,
    moved.locationOverloads,
  );
  const base = t(`stock.allocation.success.${event}`);
  const { locationOverloads } = moved;
  const links = locationOverloads.length
    ? {
        result: JSON.stringify(
          locationOverloads.map(({ locationId, locationPath }) => [
            locationId,
            locationPath,
          ]),
        ),
      }
    : undefined;
  return redirect(returnTo, warning ? `${base} ${warning}` : base, true, links);
};

/** Transition stock allocations and redirect back with success, warnings,
 *  or refusal flash. */
export const applyAllocationTransitionRedirect = async (
  command: TransitionAllocationsInput,
  returnTo: string,
  errorMessage: (
    error: TransitionAllocationsError,
  ) => string = formatAllocateError,
): Promise<Response> => {
  const moved = await transitionStockAllocations(command);
  if (!moved.ok) {
    return errorRedirect(returnTo, errorMessage(moved.error));
  }
  return allocationTransitionSuccessRedirect(
    command.event,
    moved.value,
    returnTo,
  );
};

const listingExistsPrimary = async (id: number): Promise<boolean> =>
  (await queryOnePrimary(records.listings.byId(id).probe())) !== null;

const listingStockAttachHandler = <Failure extends string>(spec: {
  readonly attach: ListingLinkWrite<unknown, Failure | CatalogImpactRefusal>;
  readonly destination: "listingStock" | "listingStockPoolAttach";
  readonly missingKey: "item_missing" | "pool_missing";
  readonly field: "stockItemId" | "poolId";
  readonly refusals: Pick<RefusalWords<Failure>, "message">;
  readonly successKey: string;
}) => {
  const read = readLinkTargetForm(spec.field, spec.missingKey);
  return createIdEntityHandler(probeEntityId(listingExistsPrimary))(
    formGuardAt(spec.destination),
  )((listingId, session, form) =>
    runLinkAttachForm({
      action: adminPath(spec.destination, { id: listingId }),
      attach: ({ id, quantityRequired }, confirmImpact) =>
        spec.attach(id, listingId, quantityRequired, confirmImpact),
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
      route: "listingStock",
      session,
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

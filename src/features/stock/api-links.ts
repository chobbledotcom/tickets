/** The JSON API for stock links and holds. */

import * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import {
  attachStockItemAccessory,
  getStockItemKitLinks,
  kitLinkOps,
  type StockItemAccessory,
  updateStockItemAccessory,
} from "#db/stock/accessories.ts";
import { getStockItemHolds } from "#db/stock/holds.ts";
import {
  itemListingLinks,
  type StockItemListing,
} from "#db/stock/item-listings.ts";
import type { ListingWrite } from "#db/stock/listing-links.ts";
import {
  poolListingLinks,
  type StockPoolListing,
} from "#db/stock/pool-listings.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { identifierMismatchMessage } from "#features/admin/confirmation.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import {
  type AuthPolicy,
  type AuthSession,
  withAuth,
} from "#features/auth/index.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn, RouteParams } from "#features/http/router.ts";
import { t } from "#i18n";
import { camelCaseKeys, snakeCaseKeys } from "#shared/column-names.ts";
import { parseApiBody } from "#shared/rest/api-body-fields.ts";
import { apiBodyRoute } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { requireRequestSession } from "#shared/session/context.ts";
import type {
  LinkFailure,
  LinkResult,
} from "#shared/stock/catalogue-impact.ts";
import { IMPACT_CODE, wireImpactConflict } from "#shared/stock/impact-wire.ts";
import { wireKitSummary } from "#shared/stock/wire.ts";
import { stockItemApi, stockPoolApi } from "./api-schema.ts";
import {
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
  stockItemRecord,
} from "./items-record.ts";
import { stockPoolListingRefusals, stockPoolRecord } from "./pools-record.ts";
import { stockLinkVerdict } from "./refusals.ts";

type StockParent = {
  readonly exists: (id: number) => Promise<boolean>;
  readonly idParam: string;
  readonly label: string;
  readonly policy: AuthPolicy<"json">;
};

const item = {
  exists: stockRowExistsPrimary(tables.stock_items),
  idParam: "itemId",
  label: stockItemRecord.api.label,
  policy: recordJsonPolicy(stockItemRecord.list),
};

type LinkRow = StockItemAccessory | StockItemListing | StockPoolListing;

const childFailure = async <Failure extends string>(
  parent: StockParent,
  refusals: RefusalWords<Failure>,
  error: LinkFailure<Failure>,
  linkParentId?: number,
): Promise<Response> => {
  if (typeof error !== "string") {
    const conflict = wireImpactConflict({
      affectedOrders: error.affectedOrders,
      code: IMPACT_CODE,
      confirmImpact: error.confirmImpact,
      error: t(error.messageKey),
    });
    return jsonResponse(conflict, 409);
  }
  const verdict = stockLinkVerdict(refusals, error);
  const label =
    verdict.kind === "not-found" &&
    linkParentId !== undefined &&
    (await parent.exists(linkParentId))
      ? "Link"
      : parent.label;
  return apiFailureResponse(label, verdict);
};

const childAnswer = <Failure extends string>(
  parent: StockParent,
  key: "accessory" | "listing",
  refusals: RefusalWords<Failure>,
  result: LinkResult<LinkRow, Failure>,
  status: number,
  linkParentId?: number,
): Response | Promise<Response> =>
  result.ok
    ? jsonResponse({ [key]: snakeCaseKeys(result.value) }, status)
    : childFailure(parent, refusals, result.error, linkParentId);

/** Parse a stock row JSON body under `policy`. Answers 404 when the stock
 *  row is missing on primary so bad input cannot mask a missing row. */
export const stockRowBodyRoute = <Schema extends v.GenericSchema>(
  spec: StockParent & { readonly schema: Schema },
  run: (
    id: number,
    parsed: v.InferOutput<Schema>,
    params: RouteParams,
    session: AuthSession,
  ) => Response | Promise<Response>,
): RouteHandlerFn => {
  const missing = () => apiFailureResponse(spec.label, { kind: "not-found" });
  return (request, params) =>
    withAuth(request, spec.policy, async (body) => {
      const id = params[spec.idParam] as number;
      const parsed = parseApiBody(spec.schema, body);
      if (!parsed.ok) {
        return (await spec.exists(id))
          ? apiErrorResponse(parsed.error)
          : missing();
      }
      return await run(id, parsed.value, params, requireRequestSession());
    });
};

const childRoute = (
  parent: StockParent,
  run: (
    id: number,
    params: RouteParams,
    body: Record<string, unknown>,
  ) => Promise<Response>,
): RouteHandlerFn =>
  apiBodyRoute(parent.policy)((body, params) =>
    run(params[parent.idParam] as number, params, body),
  );

const childHandlers = <
  Child extends
    | (typeof stockItemApi.children)[keyof typeof stockItemApi.children]
    | typeof stockPoolApi.children.listings,
  Row extends LinkRow,
  Failure extends string,
>(
  parent: StockParent,
  spec: {
    readonly child: Child;
    readonly create: (
      id: number,
      parsed: v.InferOutput<Child["createBodySchema"]>,
    ) => Promise<LinkResult<Row, Failure | "notFound">>;
    readonly detach: typeof kitLinkOps.detachConfirmed;
    readonly label: string;
    readonly refusals: RefusalWords<Failure | "notFound">;
    readonly responseKey: "accessory" | "listing";
    readonly update: (
      id: number,
      childId: number,
      parsed: v.InferOutput<Child["updateBodySchema"]>,
    ) => Promise<LinkResult<Row, Failure | "notFound">>;
  },
) => {
  const childSpec = spec.child;
  return {
    create: stockRowBodyRoute<Child["createBodySchema"]>(
      { ...parent, schema: childSpec.createBodySchema },
      async (id, parsed) =>
        childAnswer(
          parent,
          spec.responseKey,
          spec.refusals,
          await spec.create(id, parsed),
          201,
        ),
    ),
    delete: childRoute(parent, async (id, params, body) => {
      const parsed = v.safeParse(childSpec.deleteBodySchema, body);
      const fields = parsed.success ? parsed.output : null;
      const detached = await spec.detach(
        id,
        params[childSpec.idParam] as number,
        fields?.confirm_identifier ?? null,
        fields?.confirm_impact,
      );
      if (detached.ok) return jsonResponse({ status: "ok" });
      if (detached.error !== "confirmation_mismatch") {
        return childFailure(parent, spec.refusals, detached.error, id);
      }
      const issue = parsed.issues?.[0];
      return apiErrorResponse(
        issue?.path?.[0]?.key === "confirm_impact"
          ? issue.message
          : identifierMismatchMessage(spec.label),
      );
    }),
    update: stockRowBodyRoute<Child["updateBodySchema"]>(
      { ...parent, schema: childSpec.updateBodySchema },
      async (id, parsed, params) =>
        childAnswer(
          parent,
          spec.responseKey,
          spec.refusals,
          await spec.update(id, params[childSpec.idParam] as number, parsed),
          200,
          id,
        ),
    ),
  };
};

const childListRoute = <Loaded>(
  parent: StockParent,
  child: { readonly responseSchema: v.GenericSchema },
  load: (id: number) => Promise<Loaded | null>,
  format: (loaded: Loaded) => Record<string, unknown>,
): RouteHandlerFn =>
  childRoute(parent, async (id) => {
    const loaded = await load(id);
    return loaded === null
      ? apiFailureResponse(parent.label, { kind: "not-found" })
      : jsonResponse(v.parse(child.responseSchema, format(loaded)));
  });

const handleAccessoryList = childListRoute(
  item,
  stockItemApi.custom.accessories,
  getStockItemKitLinks,
  (links) => ({
    accessories: links.accessories.map(snakeCaseKeys),
    kit_summary: wireKitSummary(links.kitRollup),
    parents: links.parents.map(snakeCaseKeys),
  }),
);

const listingRoutes = <
  Row extends StockItemListing | StockPoolListing,
  Failure extends string,
>(
  parent: StockParent,
  api: typeof stockItemApi | typeof stockPoolApi,
  links: {
    attach: ListingWrite<Row, Failure | "notFound">;
    getLinks: (id: number) => Promise<readonly Row[] | null>;
    ops: Pick<typeof itemListingLinks.ops, "detachConfirmed">;
    update: ListingWrite<Row, Failure | "notFound">;
  },
  refusals: RefusalWords<Failure | "notFound">,
) => ({
  childHandlers: {
    listings: childHandlers(parent, {
      child: api.children.listings,
      create: (id, body) =>
        links.attach(
          id,
          body.listing_id,
          body.quantity_required,
          body.confirm_impact,
        ),
      detach: links.ops.detachConfirmed,
      label: "Listing name",
      refusals,
      responseKey: "listing",
      update: (id, listingId, body) =>
        links.update(
          id,
          listingId,
          body.quantity_required,
          body.confirm_impact,
        ),
    }),
  },
  customHandlers: {
    listings: childListRoute(
      parent,
      api.custom.listings,
      links.getLinks,
      (rows) => ({ listings: rows.map(snakeCaseKeys) }),
    ),
  },
});

export const stockPoolLinkApi = listingRoutes(
  {
    exists: stockRowExistsPrimary(tables.stock_pools),
    idParam: "poolId",
    label: stockPoolRecord.api.label,
    policy: recordJsonPolicy(stockPoolRecord.list),
  },
  stockPoolApi,
  poolListingLinks,
  stockPoolListingRefusals,
);

const itemLinks = listingRoutes(
  item,
  stockItemApi,
  itemListingLinks,
  stockItemListingRefusals,
);

/** Child link write handlers and custom list handlers for stock items. */
export const stockItemLinkApi = {
  childHandlers: {
    ...itemLinks.childHandlers,
    accessories: childHandlers(item, {
      child: stockItemApi.children.accessories,
      create: (itemId, { confirm_impact, ...fields }) =>
        attachStockItemAccessory(itemId, camelCaseKeys(fields), confirm_impact),
      detach: kitLinkOps.detachConfirmed,
      label: "Accessory name",
      refusals: stockItemAccessoryRefusals,
      responseKey: "accessory",
      update: (itemId, accessoryId, { confirm_impact, ...fields }) =>
        updateStockItemAccessory(
          itemId,
          accessoryId,
          camelCaseKeys(fields),
          confirm_impact,
        ),
    }),
  },
  customHandlers: {
    ...itemLinks.customHandlers,
    accessories: handleAccessoryList,
    holds: childListRoute(
      item,
      stockItemApi.custom.holds,
      getStockItemHolds,
      (holds) => ({ holds: holds.map(snakeCaseKeys) }),
    ),
  },
};

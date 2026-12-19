/**
 * Admin JSON API child link routes for stock items: kit accessories
 * (`/api/admin/stock-items/:itemId/accessories`) and linked listings
 * (`/api/admin/stock-items/:itemId/listings`).
 */

import * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import {
  attachStockItemAccessory,
  getStockItemKitLinks,
  kitLinkOps,
  type StockItemAccessory,
  updateStockItemAccessory,
} from "#db/stock/accessories.ts";
import { stockHoldsForItem } from "#db/stock/holds.ts";
import {
  attachStockItemListing,
  getStockItemListings,
  listingLinkOps,
  type StockItemListing,
  updateStockItemListing,
} from "#db/stock/item-listings.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { identifierMismatchMessage } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { type AuthSession, withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import { DeleteBodySchema } from "#shared/admin-api-resources.ts";
import { stockItemApi } from "#shared/admin-api-stock.ts";
import { camelCaseKeys } from "#shared/column-names.ts";
import {
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
  stockItemRecord,
} from "#shared/records/stock-items.ts";
import { apiBodyRoute, parseApiBody } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy, recordWireRow } from "#shared/rest/record-api.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import type { Result } from "#shared/result.ts";
import type { StockAccessoryFailure } from "#shared/stock/accessories.ts";
import type { StockItemListingFailure } from "#shared/stock/item-listings.ts";
import { serializeWire, wireKitSummary } from "#shared/stock/wire.ts";

const itemPolicy = recordJsonPolicy(stockItemRecord.list);
const itemExistsPrimary = stockRowExistsPrimary(tables.stock_items);

const wireLink = <Row extends StockItemAccessory | StockItemListing>(
  link: Row,
) => recordWireRow(link, []) as Record<string, unknown>;

const itemNotFound = (): Response =>
  apiFailureResponse(stockItemRecord.api.label, { kind: "not-found" });

const itemChildFailure = async <Failure extends string>(
  refusals: RefusalWords<Failure>,
  error: Failure,
  linkParentId?: number,
): Promise<Response> => {
  const verdict = refusalVerdict(refusals, error);
  const label =
    verdict.kind === "not-found" &&
    linkParentId !== undefined &&
    (await itemExistsPrimary(linkParentId))
      ? "Link"
      : stockItemRecord.api.label;
  return apiFailureResponse(label, verdict);
};

const itemChildAnswer = <
  Row extends StockItemAccessory | StockItemListing,
  Failure extends string,
>(
  key: "accessory" | "listing",
  refusals: RefusalWords<Failure>,
  result: Result<Row, Failure>,
  status: number,
  linkParentId?: number,
): Response | Promise<Response> =>
  result.ok
    ? jsonResponse({ [key]: wireLink(result.value) }, status)
    : itemChildFailure(refusals, result.error, linkParentId);

/** Parse a stock row JSON body under `policy`. Answers 404 when the stock
 *  row is missing on primary so bad input cannot mask a missing row. */
export const stockRowBodyRoute = <Schema extends v.GenericSchema>(
  spec: {
    readonly exists: (id: number) => Promise<boolean>;
    readonly idParam: string;
    readonly label: string;
    readonly policy: ReturnType<typeof recordJsonPolicy>;
    readonly schema: Schema;
  },
  run: (
    id: number,
    parsed: v.InferOutput<Schema>,
    params: RouteParams,
    session: AuthSession,
  ) => Response | Promise<Response>,
): RouteHandlerFn => {
  const missing = () => apiFailureResponse(spec.label, { kind: "not-found" });
  return (request, params) =>
    withAuth(request, spec.policy, async (session, body) => {
      const id = params[spec.idParam] as number;
      const parsed = parseApiBody(spec.schema, body);
      if (!parsed.ok) {
        return (await spec.exists(id))
          ? apiErrorResponse(parsed.error)
          : missing();
      }
      return await run(id, parsed.value, params, session);
    });
};

const itemChildRoute = (
  run: (
    itemId: number,
    params: RouteParams,
    body: Record<string, unknown>,
  ) => Promise<Response>,
): RouteHandlerFn =>
  apiBodyRoute(itemPolicy)((body, params) =>
    run(params.itemId as number, params, body),
  );

/** Parse a child link request body, answering 404 when the stock item is
 *  missing so invalid bodies still distinguish missing items from bad input. */
const withItemChildBody = <Schema extends v.GenericSchema>(
  schema: Schema,
  run: (
    itemId: number,
    params: RouteParams,
    parsed: v.InferOutput<Schema>,
  ) => Promise<Response>,
): RouteHandlerFn =>
  stockRowBodyRoute(
    {
      exists: itemExistsPrimary,
      idParam: "itemId",
      label: stockItemRecord.api.label,
      policy: itemPolicy,
      schema,
    },
    (itemId, parsed, params) => run(itemId, params, parsed),
  );

const itemChildHandlers = <
  ChildName extends keyof typeof stockItemApi.children,
  Row extends StockItemAccessory | StockItemListing,
  Failure extends string,
>(spec: {
  readonly child: ChildName;
  readonly create: (
    itemId: number,
    parsed: v.InferOutput<
      (typeof stockItemApi.children)[ChildName]["createBodySchema"]
    >,
  ) => Promise<Result<Row, Failure>>;
  readonly detach: (
    itemId: number,
    childId: number,
    confirmation: string | null,
  ) => Promise<Result<void, Failure | "confirmation_mismatch">>;
  readonly label: string;
  readonly refusals: RefusalWords<Failure>;
  readonly responseKey: "accessory" | "listing";
  readonly update: (
    itemId: number,
    childId: number,
    parsed: v.InferOutput<
      (typeof stockItemApi.children)[ChildName]["updateBodySchema"]
    >,
  ) => Promise<Result<Row, Failure>>;
}) => {
  const childSpec = stockItemApi.children[spec.child];
  return {
    create: withItemChildBody(
      childSpec.createBodySchema,
      async (itemId, _params, parsed) =>
        itemChildAnswer(
          spec.responseKey,
          spec.refusals,
          await spec.create(itemId, parsed),
          201,
        ),
    ),
    delete: itemChildRoute(async (itemId, params, body) => {
      const parsed = v.safeParse(DeleteBodySchema, body);
      const detached = await spec.detach(
        itemId,
        params[childSpec.idParam] as number,
        parsed.success ? parsed.output.confirm_identifier : null,
      );
      if (detached.ok) return jsonResponse({ status: "ok" });
      return detached.error === "confirmation_mismatch"
        ? apiErrorResponse(identifierMismatchMessage(spec.label))
        : itemChildFailure(spec.refusals, detached.error, itemId);
    }),
    update: withItemChildBody(
      childSpec.updateBodySchema,
      async (itemId, params, parsed) =>
        itemChildAnswer(
          spec.responseKey,
          spec.refusals,
          await spec.update(
            itemId,
            params[childSpec.idParam] as number,
            parsed,
          ),
          200,
          itemId,
        ),
    ),
  };
};

const childListRoute = <Child extends "accessories" | "listings", Loaded>(
  child: Child,
  load: (itemId: number) => Promise<Loaded | null>,
  format: (loaded: Loaded) => Record<string, unknown>,
): RouteHandlerFn =>
  itemChildRoute(async (itemId) => {
    const loaded = await load(itemId);
    return loaded === null
      ? itemNotFound()
      : jsonResponse(
          v.parse(stockItemApi.custom[child].responseSchema, format(loaded)),
        );
  });

const handleAccessoryList = childListRoute(
  "accessories",
  getStockItemKitLinks,
  (links) => ({
    accessories: links.accessories.map(wireLink),
    kit_summary: wireKitSummary(links.kitRollup),
    parents: links.parents.map(wireLink),
  }),
);

const handleListingList = childListRoute(
  "listings",
  getStockItemListings,
  (listings) => ({ listings: listings.map(wireLink) }),
);

const wireHolds = serializeWire(stockItemApi.custom.holds.responseSchema);

/** Child link write handlers and custom list handlers for stock items. */
export const stockItemLinkApi = {
  childHandlers: {
    accessories: itemChildHandlers<
      "accessories",
      StockItemAccessory,
      StockAccessoryFailure
    >({
      child: "accessories",
      create: (itemId, parsed) =>
        attachStockItemAccessory(itemId, camelCaseKeys(parsed)),
      detach: kitLinkOps.detachConfirmed,
      label: "Accessory name",
      refusals: stockItemAccessoryRefusals,
      responseKey: "accessory",
      update: (itemId, accessoryId, parsed) =>
        updateStockItemAccessory(itemId, accessoryId, camelCaseKeys(parsed)),
    }),
    listings: itemChildHandlers<
      "listings",
      StockItemListing,
      StockItemListingFailure
    >({
      child: "listings",
      create: (itemId, parsed) =>
        attachStockItemListing(
          itemId,
          parsed.listing_id,
          parsed.quantity_required,
        ),
      detach: listingLinkOps.detachConfirmed,
      label: "Listing name",
      refusals: stockItemListingRefusals,
      responseKey: "listing",
      update: (itemId, listingId, parsed) =>
        updateStockItemListing(itemId, listingId, parsed.quantity_required),
    }),
  },
  customHandlers: {
    accessories: handleAccessoryList,
    holds: itemChildRoute(async (itemId) => {
      if (!(await itemExistsPrimary(itemId))) return itemNotFound();
      const holds = await stockHoldsForItem(itemId);
      return jsonResponse(wireHolds({ holds }));
    }),
    listings: handleListingList,
  },
};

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
  updateStockItemAccessory,
} from "#db/stock/accessories.ts";
import {
  attachStockItemListing,
  getStockItemListings,
  listingLinkOps,
  updateStockItemListing,
} from "#db/stock/item-listings.ts";
import type { ListingLinkWrite } from "#db/stock/listing-links.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { identifierMismatchMessage } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { type AuthSession, withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import { DeleteBodySchema } from "#shared/admin-api-resources.ts";
import { stockItemApi } from "#shared/admin-api-stock.ts";
import {
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
  stockItemRecord,
} from "#shared/records/stock-items.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy, recordWireRow } from "#shared/rest/record-api.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import type { Result } from "#shared/result.ts";
import { kitOptionsFromWire } from "#shared/stock/accessories.ts";
import { wireKitSummary } from "#shared/stock/wire.ts";

const itemPolicy = recordJsonPolicy(stockItemRecord.list);
const itemExistsPrimary = stockRowExistsPrimary(tables.stock_items);

export const wireStockLink = <Row extends Record<string, unknown>>(
  link: Row,
): Record<string, unknown> => recordWireRow(link, []);

type StockParentSpec = {
  readonly exists: (id: number) => Promise<boolean>;
  readonly idParam: string;
  readonly label: string;
  readonly policy: ReturnType<typeof recordJsonPolicy>;
};

type DetachConfirmedFn<Failure extends string> = (
  parentId: number,
  childId: number,
  confirmation: string | null,
) => Promise<Result<void, Failure | "confirmation_mismatch">>;

/** Parent-scoped child link API builder shared by stock items and stock pools. */
export const stockParentLinkApi = (parent: StockParentSpec) => {
  const parentNotFound = (): Response =>
    apiFailureResponse(parent.label, { kind: "not-found" });

  const childFailure = async <Failure extends string>(
    refusals: RefusalWords<Failure>,
    error: Failure,
    linkParentId?: number,
  ): Promise<Response> => {
    const verdict = refusalVerdict(refusals, error);
    const label =
      verdict.kind === "not-found" &&
      linkParentId !== undefined &&
      (await parent.exists(linkParentId))
        ? "Link"
        : parent.label;
    return apiFailureResponse(label, verdict);
  };

  const childAnswer = <
    Row extends Record<string, unknown>,
    Failure extends string,
  >(
    key: "accessory" | "listing",
    refusals: RefusalWords<Failure>,
    result: Result<Row, Failure>,
    status: number,
    linkParentId?: number,
  ): Response | Promise<Response> =>
    result.ok
      ? jsonResponse({ [key]: wireStockLink(result.value) }, status)
      : childFailure(refusals, result.error, linkParentId);

  const parentRoute =
    (
      run: (
        parentId: number,
        params: RouteParams,
        body: Record<string, unknown>,
      ) => Promise<Response>,
    ): RouteHandlerFn =>
    (request, params) =>
      withAuth(request, parent.policy, (_session, body) =>
        run(params[parent.idParam] as number, params, body),
      );

  const withBody = <Schema extends v.GenericSchema>(
    schema: Schema,
    run: (
      parentId: number,
      params: RouteParams,
      parsed: v.InferOutput<Schema>,
    ) => Promise<Response>,
  ): RouteHandlerFn =>
    stockRowBodyRoute({ ...parent, schema }, (parentId, parsed, params) =>
      run(parentId, params, parsed),
    );

  const childHandlers = <
    CreateSchema extends v.GenericSchema,
    UpdateSchema extends v.GenericSchema,
    Row extends Record<string, unknown>,
    Failure extends string,
  >(spec: {
    readonly childSpec: {
      readonly createBodySchema: CreateSchema;
      readonly idParam: string;
      readonly updateBodySchema: UpdateSchema;
    };
    readonly create: (
      parentId: number,
      parsed: v.InferOutput<CreateSchema>,
    ) => Promise<Result<Row, Failure>>;
    readonly detach: DetachConfirmedFn<Failure>;
    readonly label: string;
    readonly refusals: RefusalWords<Failure>;
    readonly responseKey: "accessory" | "listing";
    readonly update: (
      parentId: number,
      childId: number,
      parsed: v.InferOutput<UpdateSchema>,
    ) => Promise<Result<Row, Failure>>;
  }) => ({
    create: withBody(
      spec.childSpec.createBodySchema,
      async (parentId, _params, parsed) =>
        childAnswer(
          spec.responseKey,
          spec.refusals,
          await spec.create(parentId, parsed),
          201,
        ),
    ),
    delete: parentRoute(async (parentId, params, body) => {
      const parsed = v.safeParse(DeleteBodySchema, body);
      const detached = await spec.detach(
        parentId,
        params[spec.childSpec.idParam] as number,
        parsed.success ? parsed.output.confirm_identifier : null,
      );
      if (detached.ok) return jsonResponse({ status: "ok" });
      return detached.error === "confirmation_mismatch"
        ? apiErrorResponse(identifierMismatchMessage(spec.label))
        : childFailure(spec.refusals, detached.error, parentId);
    }),
    update: withBody(
      spec.childSpec.updateBodySchema,
      async (parentId, params, parsed) =>
        childAnswer(
          spec.responseKey,
          spec.refusals,
          await spec.update(
            parentId,
            params[spec.childSpec.idParam] as number,
            parsed,
          ),
          200,
          parentId,
        ),
    ),
  });

  const listRoute = <Schema extends v.GenericSchema, Loaded>(
    responseSchema: Schema,
    load: (parentId: number) => Promise<Loaded | null>,
    format: (loaded: Loaded) => Record<string, unknown>,
  ): RouteHandlerFn =>
    parentRoute(async (parentId) => {
      const loaded = await load(parentId);
      return loaded === null
        ? parentNotFound()
        : jsonResponse(v.parse(responseSchema, format(loaded)));
    });

  const listingChildHandlers = <
    CreateSchema extends v.GenericSchema<
      unknown,
      { readonly listing_id: number; readonly quantity_required: number }
    >,
    UpdateSchema extends v.GenericSchema<
      unknown,
      { readonly quantity_required: number }
    >,
    Row extends Record<string, unknown>,
    Failure extends string,
  >(
    childSpec: {
      readonly createBodySchema: CreateSchema;
      readonly idParam: string;
      readonly updateBodySchema: UpdateSchema;
    },
    links: {
      readonly attach: ListingLinkWrite<Row, Failure>;
      readonly ops: {
        readonly detachConfirmed: DetachConfirmedFn<Failure>;
      };
      readonly update: ListingLinkWrite<Row, Failure>;
    },
    refusals: RefusalWords<Failure>,
  ) =>
    childHandlers({
      childSpec,
      create: (parentId, parsed) =>
        links.attach(parentId, parsed.listing_id, parsed.quantity_required),
      detach: links.ops.detachConfirmed,
      label: "Listing name",
      refusals,
      responseKey: "listing",
      update: (parentId, listingId, parsed) =>
        links.update(parentId, listingId, parsed.quantity_required),
    });

  return { childHandlers, listingChildHandlers, listRoute };
};

/** Parse a stock row JSON body under `policy`. Answers 404 when the stock
 *  row is missing on primary so bad input cannot mask a missing row. */
export const stockRowBodyRoute = <Schema extends v.GenericSchema>(
  spec: StockParentSpec & { readonly schema: Schema },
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

const itemLinks = stockParentLinkApi({
  exists: itemExistsPrimary,
  idParam: "itemId",
  label: stockItemRecord.api.label,
  policy: itemPolicy,
});

const handleAccessoryList = itemLinks.listRoute(
  stockItemApi.custom.accessories.responseSchema,
  getStockItemKitLinks,
  (links) => ({
    accessories: links.accessories.map(wireStockLink),
    kit_summary: wireKitSummary(links.kitRollup),
    parents: links.parents.map(wireStockLink),
  }),
);

const handleListingList = itemLinks.listRoute(
  stockItemApi.custom.listings.responseSchema,
  getStockItemListings,
  (listings) => ({ listings: listings.map(wireStockLink) }),
);

/** Child link write handlers and custom list handlers for stock items. */
export const stockItemLinkApi = {
  childHandlers: {
    accessories: itemLinks.childHandlers({
      childSpec: stockItemApi.children.accessories,
      create: (itemId, parsed) =>
        attachStockItemAccessory(itemId, {
          accessoryItemId: parsed.accessory_item_id,
          ...kitOptionsFromWire(parsed),
        }),
      detach: kitLinkOps.detachConfirmed,
      label: "Accessory name",
      refusals: stockItemAccessoryRefusals,
      responseKey: "accessory",
      update: (itemId, accessoryId, parsed) =>
        updateStockItemAccessory(
          itemId,
          accessoryId,
          kitOptionsFromWire(parsed),
        ),
    }),
    listings: itemLinks.listingChildHandlers(
      stockItemApi.children.listings,
      {
        attach: attachStockItemListing,
        ops: listingLinkOps,
        update: updateStockItemListing,
      },
      stockItemListingRefusals,
    ),
  },
  customHandlers: {
    accessories: handleAccessoryList,
    listings: handleListingList,
  },
};

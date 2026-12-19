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
import { getStockItemHolds } from "#db/stock/holds.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import type { DetachConfirmed } from "#db/stock/link-writes.ts";
import type { ListingLinkWrite } from "#db/stock/listing-links.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { identifierMismatchMessage } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import {
  adminApiIdParam,
  DeleteBodySchema,
} from "#shared/admin-api-resources.ts";
import { stockItemApi } from "#shared/admin-api-stock.ts";
import { camelCaseKeys } from "#shared/column-names.ts";
import {
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
  stockItemRecord,
} from "#shared/records/stock-items.ts";
import { apiBodyRoute, apiRowBodyRoute } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy, recordWireRow } from "#shared/rest/record-api.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import type { Result } from "#shared/result.ts";
import {
  type CatalogImpactRefusal,
  isCatalogImpactRefusal,
} from "#shared/stock/forecast/catalog-impact.ts";
import { wireKitSummary } from "#shared/stock/wire.ts";
import {
  bodyConfirmImpact,
  catalogImpactApiResponse,
} from "./impact-response.ts";

const itemPolicy = recordJsonPolicy(stockItemRecord.list);
const itemExistsPrimary = stockRowExistsPrimary(tables.stock_items);

const wireStockLink = <Row extends Record<string, unknown>>(
  link: Row,
): Record<string, unknown> => recordWireRow(link, []);

type StockParentSpec = {
  readonly exists: (id: number) => Promise<boolean>;
  readonly label: string;
  readonly policy: ReturnType<typeof recordJsonPolicy>;
};

/** Parent-scoped child link API builder shared by stock items and stock pools. */
export const stockParentLinkApi = (parent: StockParentSpec) => {
  const idParam = adminApiIdParam(parent.label);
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
    result: Result<Row, Failure | CatalogImpactRefusal>,
    status: number,
    staleImpact: boolean,
    linkParentId?: number,
  ): Response | Promise<Response> => {
    if (result.ok) {
      return jsonResponse({ [key]: wireStockLink(result.value) }, status);
    }
    if (isCatalogImpactRefusal(result.error)) {
      return catalogImpactApiResponse(result.error.impact, staleImpact);
    }
    return childFailure(refusals, result.error, linkParentId);
  };

  const parentRoute = (
    run: (
      parentId: number,
      params: RouteParams,
      body: Record<string, unknown>,
    ) => Promise<Response>,
  ): RouteHandlerFn =>
    apiBodyRoute(parent.policy)((body, params) =>
      run(params[idParam] as number, params, body),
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
    ) => Promise<Result<Row, Failure | CatalogImpactRefusal>>;
    readonly detach: DetachConfirmed<Failure | CatalogImpactRefusal>;
    readonly label: string;
    readonly refusals: RefusalWords<Failure>;
    readonly responseKey: "accessory" | "listing";
    readonly update: (
      parentId: number,
      childId: number,
      parsed: v.InferOutput<UpdateSchema>,
    ) => Promise<Result<Row, Failure | CatalogImpactRefusal>>;
  }) => ({
    create: apiRowBodyRoute(
      { ...parent, schema: spec.childSpec.createBodySchema },
      async (parentId, parsed) =>
        childAnswer(
          spec.responseKey,
          spec.refusals,
          await spec.create(parentId, parsed),
          201,
          bodyConfirmImpact(parsed as Record<string, unknown>) !== undefined,
        ),
    ),
    delete: parentRoute(async (parentId, params, body) => {
      const parsed = v.safeParse(DeleteBodySchema, body);
      const confirmImpact = bodyConfirmImpact(body);
      const detached = await spec.detach(
        parentId,
        params[spec.childSpec.idParam] as number,
        parsed.success ? parsed.output.confirm_identifier : null,
        confirmImpact,
      );
      if (detached.ok) return jsonResponse({ status: "ok" });
      if (isCatalogImpactRefusal(detached.error)) {
        return catalogImpactApiResponse(
          detached.error.impact,
          confirmImpact !== undefined,
        );
      }
      return detached.error === "confirmation_mismatch"
        ? apiErrorResponse(identifierMismatchMessage(spec.label))
        : childFailure(spec.refusals, detached.error, parentId);
    }),
    update: apiRowBodyRoute(
      { ...parent, schema: spec.childSpec.updateBodySchema },
      async (parentId, parsed, params) =>
        childAnswer(
          spec.responseKey,
          spec.refusals,
          await spec.update(
            parentId,
            params[spec.childSpec.idParam] as number,
            parsed,
          ),
          200,
          bodyConfirmImpact(parsed as Record<string, unknown>) !== undefined,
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

  const listingRoutes = <
    Row extends Record<string, unknown>,
    Failure extends string,
  >(
    api: {
      children: {
        listings: Omit<typeof stockItemApi.children.listings, "responseSchema">;
      };
      custom: { listings: { responseSchema: v.GenericSchema } };
    },
    links: {
      readonly attach: ListingLinkWrite<Row, Failure | CatalogImpactRefusal>;
      readonly getLinks: (parentId: number) => Promise<Row[] | null>;
      readonly ops: {
        readonly detachConfirmed: DetachConfirmed<
          Failure | CatalogImpactRefusal
        >;
      };
      readonly update: ListingLinkWrite<Row, Failure | CatalogImpactRefusal>;
    },
    refusals: RefusalWords<Failure>,
  ) => ({
    list: listRoute(
      api.custom.listings.responseSchema,
      links.getLinks,
      (listings) => ({
        listings: listings.map(wireStockLink),
      }),
    ),
    write: childHandlers({
      childSpec: api.children.listings,
      create: (parentId, parsed) =>
        links.attach(
          parentId,
          parsed.listing_id,
          parsed.quantity_required,
          parsed.confirm_impact,
        ),
      detach: links.ops.detachConfirmed,
      label: "Listing name",
      refusals,
      responseKey: "listing",
      update: (parentId, listingId, parsed) =>
        links.update(
          parentId,
          listingId,
          parsed.quantity_required,
          parsed.confirm_impact,
        ),
    }),
  });

  return { childHandlers, listingRoutes, listRoute };
};

const itemLinks = stockParentLinkApi({
  exists: itemExistsPrimary,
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

const listingRoutes = itemLinks.listingRoutes(
  stockItemApi,
  itemListingLinks,
  stockItemListingRefusals,
);

const handleHoldsList = itemLinks.listRoute(
  stockItemApi.custom.holds.responseSchema,
  getStockItemHolds,
  (holds) => ({ holds: holds.map(wireStockLink) }),
);

/** Child link write handlers and custom list handlers for stock items. */
export const stockItemLinkApi = {
  childHandlers: {
    accessories: itemLinks.childHandlers({
      childSpec: stockItemApi.children.accessories,
      create: (itemId, parsed) =>
        attachStockItemAccessory(itemId, camelCaseKeys(parsed)),
      detach: kitLinkOps.detachConfirmed,
      label: "Accessory name",
      refusals: stockItemAccessoryRefusals,
      responseKey: "accessory",
      update: (itemId, accessoryId, parsed) =>
        updateStockItemAccessory(itemId, accessoryId, camelCaseKeys(parsed)),
    }),
    listings: listingRoutes.write,
  },
  customHandlers: {
    accessories: handleAccessoryList,
    holds: handleHoldsList,
    listings: listingRoutes.list,
  },
};

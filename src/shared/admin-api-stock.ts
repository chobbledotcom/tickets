// effects: pure
/** The stock wire shapes: one location row and one item row, and the two
 *  write bodies of each. Each resource also has a route that moves
 *  a row to another status. The resource table and the stock routes read
 *  them from here. */

import * as v from "valibot";
import { DeleteBodySchema } from "#shared/admin-api-delete.ts";
import { stockAttachmentRoutes } from "#shared/admin-api-stock-attachments.ts";
import {
  readWriteCustomRoutes,
  resourceTableRow,
} from "#shared/admin-api-table-row.ts";
import {
  apiBodyPair,
  fieldViews,
  idListField,
  idRow,
  writeSchemas,
} from "#shared/rest/api-body-fields.ts";
import type { FieldSpecs } from "#shared/rest/field-specs.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import {
  AttachAccessoryBodySchema,
  StockItemAccessoryRowSchema,
  UpdateAccessoryBodySchema,
} from "#shared/stock/accessories.ts";
import {
  CreateStockHoldBodySchema,
  ReleaseStockHoldBodySchema,
  StockHoldRowSchema,
} from "#shared/stock/hold-wire.ts";
import { StockHoldRefusalSchema } from "#shared/stock/holds.ts";
import { stockLinkBody } from "#shared/stock/impact-wire.ts";
import {
  AttachItemListingBodySchema,
  StockItemListingRowSchema,
  StockPoolListingRowSchema,
  UpdateItemListingBodySchema,
} from "#shared/stock/item-listings.ts";
import {
  StockItemStatusSchema,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import { StockPoolRowSchema } from "#shared/stock/pools.ts";
import {
  PositiveWholeNumber,
  StockScanTokenSchema,
} from "#shared/stock/primitives.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  inspectResponseSchema,
  itemWriteResponseSchema,
  KitSummarySchema,
  LocationCapacitySchema,
  MOVE_RESPONSE_FIELDS,
  StockItemMoveBodySchema,
  StockItemSummarySchema,
  StockItemTransitionBodySchema,
  StockLocationOverloadConflictSchema,
  WarehouseLabelsResponseSchema,
  WarehouseScanConflictSchema,
  WarehouseScanResultSchema,
  WarehouseSettingsResponseSchema,
  WarehouseSettingsSchema,
} from "#shared/stock/wire.ts";
import { IsoDateSchema } from "#shared/validation/date-string.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

const UPDATE_READS_REVISION = {
  updateOnly: { [REVISION_FIELD]: RevisionSchema },
};

/** The wire row, write bodies, and status route of one stock
 *  resource. `target` names the target whose id param the status route uses. */
const stockResource = <
  Specs extends FieldSpecs,
  Status extends v.GenericSchema,
  const Target extends keyof typeof STOCK_SYSTEM.targets,
  TransitionBody extends v.GenericSchema,
  Extra extends v.ObjectEntries,
  ExtraBody extends Parameters<typeof apiBodyPair>[0] = Record<never, never>,
>(spec: {
  extraBodyFields?: ExtraBody;
  extraRow: Extra;
  fields: Specs;
  status: Status;
  target: Target;
  transitionBodySchema: TransitionBody;
}) => {
  const { idParam: param, singular } = STOCK_SYSTEM.targets[spec.target];
  const views = apiFieldsOf(spec.fields);
  const bodies = apiBodyPair(
    {
      ...views,
      ...(spec.extraBodyFields ?? ({} as ExtraBody)),
      attribute_option_ids: idListField("attribute_option_ids"),
    },
    UPDATE_READS_REVISION,
  );
  return {
    api: {
      access: [
        ...spec.fields,
        { feature: "attributes" as const, key: "attributeOptionIds" },
      ],
      ...writeSchemas(bodies),
      custom: {
        ...stockAttachmentRoutes(param, singular),
        transition: {
          bodySchema: spec.transitionBodySchema,
          method: "POST",
          subpath: `:${param}/transition`,
        },
      },
      fields: spec.fields,
      updateRequiredKeys: [REVISION_FIELD],
    } as const,
    row: idRow({
      ...fieldViews(views, "create"),
      ...spec.extraRow,
      attribute_option_ids: v.optional(v.array(PositiveWholeNumber)),
      revision: RevisionSchema,
      scan_token: StockScanTokenSchema,
      status: spec.status,
    }),
  };
};

const locationResource = stockResource({
  extraRow: { capacity: LocationCapacitySchema, path: v.string() },
  fields: STOCK_SYSTEM.fields.location,
  status: StockLocationStatusSchema,
  target: "stock_location",
  transitionBodySchema: STOCK_SYSTEM.machines.location.TransitionSchema,
});

/** One location as the admin API answers with it. `path` is the code of each
 *  location from the top of the tree down to this one. An update sends the
 *  `revision` that it read. */
export const StockLocationRowSchema = locationResource.row;
export const StockLocationTransitionResponseSchema = v.object({
  location: StockLocationRowSchema,
  replayed: v.boolean(),
});
export const stockLocationApi = {
  ...locationResource.api,
  custom: {
    ...locationResource.api.custom,
    transition: {
      ...locationResource.api.custom.transition,
      responseSchema: StockLocationTransitionResponseSchema,
    },
  },
} as const;

const deleteBodySchema = stockLinkBody(DeleteBodySchema.entries);
const listingBodies = {
  createBodySchema: stockLinkBody(AttachItemListingBodySchema.entries),
  deleteBodySchema,
  updateBodySchema: stockLinkBody(UpdateItemListingBodySchema.entries),
};

const listingApi = <const Id extends string, Row extends v.GenericSchema>(
  id: Id,
  row: Row,
) =>
  ({
    child: {
      ...listingBodies,
      idParam: "listingId",
      path: "listings",
      responseSchema: v.looseObject({ listing: row }),
    },
    list: {
      method: "GET",
      responseSchema: v.object({ listings: v.array(row) }),
      subpath: `:${id}/listings`,
    },
  }) as const;

const itemLinks = listingApi(
  STOCK_SYSTEM.targets.stock_item.idParam,
  StockItemListingRowSchema,
);
const poolLinks = listingApi("poolId", StockPoolListingRowSchema);
const poolBodies = apiBodyPair(apiFieldsOf(STOCK_SYSTEM.fields.pool));
export const stockPoolApi = {
  ...resourceTableRow("Pool", "stock-pools", StockPoolRowSchema),
  children: { listings: poolLinks.child },
  createBodySchema: poolBodies.create,
  custom: { listings: poolLinks.list },
  fields: STOCK_SYSTEM.fields.pool,
  updateBodySchema: poolBodies.update,
} as const;

const FORBIDDEN_LISTING_ID_MESSAGE =
  "Do not send listing_id on a stock item. Use /api/admin/stock-items/:itemId/listings instead.";

const itemResource = stockResource({
  extraBodyFields: {
    listing_id: {
      create: v.optional(v.never(FORBIDDEN_LISTING_ID_MESSAGE)),
      update: v.never(FORBIDDEN_LISTING_ID_MESSAGE),
    },
  },
  // The entry limit does not apply to batches already in stock.
  extraRow: { quantity: v.optional(integerAtLeast(0)) },
  fields: STOCK_SYSTEM.fields.item,
  status: StockItemStatusSchema,
  target: "stock_item",
  transitionBodySchema: StockItemTransitionBodySchema,
});

/** One stock item as the admin API answers with it. An update sends the
 *  `revision` that it read. */
export const StockItemRowSchema = itemResource.row;
/** Response envelope for `POST /api/admin/stock-items/:itemId/move`. */
export const StockItemMoveResponseSchema = itemWriteResponseSchema(
  StockItemRowSchema,
  MOVE_RESPONSE_FIELDS,
);

/** Response envelope for `POST /api/admin/stock-items/:itemId/transition`. */
export const StockItemTransitionResponseSchema = itemWriteResponseSchema(
  StockItemRowSchema,
  {},
);

/** Response envelope for `GET /api/admin/warehouse/inspect`. */
export const WarehouseInspectResponseSchema = inspectResponseSchema(
  StockItemRowSchema,
  StockLocationRowSchema,
);

const holdResponse = v.object({ hold: StockHoldRowSchema });
const holdCreated = v.object({
  ...holdResponse.entries,
  replayed: v.boolean(),
});
const holdConflict = v.variant("code", [
  v.object({ code: StockHoldRefusalSchema, error: v.string() }),
  v.object({
    available: integerAtLeast(0),
    code: v.literal("hold_unavailable"),
    conflict_day: IsoDateSchema,
    error: v.string(),
  }),
]);

export const stockHoldApi = {
  createBodySchema: CreateStockHoldBodySchema,
  createConflictSchema: holdConflict,
  createResponseSchema: holdCreated,
  custom: {
    release: {
      bodySchema: ReleaseStockHoldBodySchema,
      conflictSchema: holdConflict,
      method: "POST",
      responseSchema: holdResponse,
      subpath: ":holdId/release",
    },
  },
  label: "Hold",
  path: "stock-holds",
  serves: { create: true },
  singleSchema: holdCreated,
} as const;

export const stockItemApi = {
  ...itemResource.api,
  children: {
    accessories: {
      createBodySchema: stockLinkBody(AttachAccessoryBodySchema.entries),
      deleteBodySchema,
      idParam: "accessoryId",
      path: "accessories",
      responseSchema: v.looseObject({ accessory: StockItemAccessoryRowSchema }),
      updateBodySchema: stockLinkBody(UpdateAccessoryBodySchema.entries),
    },
    listings: itemLinks.child,
  },
  custom: {
    ...itemResource.api.custom,
    accessories: {
      method: "GET",
      responseSchema: v.object({
        accessories: v.array(StockItemAccessoryRowSchema),
        kit_summary: KitSummarySchema,
        parents: v.array(StockItemAccessoryRowSchema),
      }),
      subpath: `:${STOCK_SYSTEM.targets.stock_item.idParam}/accessories`,
    },
    holds: {
      method: "GET",
      responseSchema: v.object({ holds: v.array(StockHoldRowSchema) }),
      subpath: `:${STOCK_SYSTEM.targets.stock_item.idParam}/holds`,
    },
    listings: itemLinks.list,
    move: {
      bodySchema: StockItemMoveBodySchema,
      conflictSchema: StockLocationOverloadConflictSchema,
      destination: "stockScanner",
      method: "POST",
      responseSchema: StockItemMoveResponseSchema,
      subpath: `:${STOCK_SYSTEM.targets.stock_item.idParam}/move`,
    },
    transition: {
      bodySchema: StockItemTransitionBodySchema,
      destination: "stockScanner",
      method: "POST",
      responseSchema: StockItemTransitionResponseSchema,
      subpath: `:${STOCK_SYSTEM.targets.stock_item.idParam}/transition`,
    },
  },
} as const;

const warehouseSettingsRoutes = readWriteCustomRoutes(
  "settings",
  WarehouseSettingsResponseSchema,
  WarehouseSettingsSchema,
);

const warehouseGetRoute = <Schema extends v.GenericSchema>(
  subpath: string,
  destination: "stockScanner" | "stockLabels",
  responseSchema: Schema,
) => ({ destination, method: "GET" as const, responseSchema, subpath });

/** The stock resources share their machine, path, and request declarations. */
export const stockApiResources = {
  [stockHoldApi.path]: stockHoldApi,
  [STOCK_SYSTEM.targets.stock_item.apiPath]: {
    ...stockItemApi,
    ...resourceTableRow(
      "Item",
      STOCK_SYSTEM.targets.stock_item.apiPath,
      StockItemRowSchema,
    ),
    listSchema: v.looseObject({
      "stock-items": v.array(StockItemRowSchema),
      summary: StockItemSummarySchema,
    }),
  },
  [STOCK_SYSTEM.targets.stock_location.apiPath]: {
    ...stockLocationApi,
    ...resourceTableRow(
      "Location",
      STOCK_SYSTEM.targets.stock_location.apiPath,
      StockLocationRowSchema,
    ),
  },
  "stock-pools": stockPoolApi,
  warehouse: {
    custom: {
      inspect: warehouseGetRoute(
        "inspect",
        "stockScanner",
        WarehouseInspectResponseSchema,
      ),
      labels: warehouseGetRoute(
        "labels",
        "stockLabels",
        WarehouseLabelsResponseSchema,
      ),
      scan: {
        ...warehouseGetRoute("scan", "stockScanner", WarehouseScanResultSchema),
        conflictSchema: WarehouseScanConflictSchema,
      },
      settings: warehouseSettingsRoutes.get,
      updateSettings: {
        ...warehouseSettingsRoutes.put,
        destination: "settingsWarehouse",
      },
    },
    label: "Warehouse",
    listSchema: WarehouseSettingsResponseSchema,
    path: "warehouse",
    serves: {},
    singleSchema: WarehouseSettingsResponseSchema,
  },
} as const;

// effects: pure
/** Admin JSON API contract for stock pools, stock allocations, and the
 *  future-day warehouse stock forecast. */

import * as v from "valibot";
import { resourceTableRow } from "#shared/admin-api-table-row.ts";
import { apiBodyPair } from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import {
  CreateStockAllocationBodySchema,
  StockAllocationBlockerSchema,
  StockAllocationRowSchema,
  StockAllocationWarningSchema,
} from "#shared/stock/allocation-wire.ts";
import { StockForecastResponseSchema } from "#shared/stock/forecast-wire.ts";
import { listingLinkChildApi } from "#shared/stock/item-listings.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";
import {
  StockPoolListingRowSchema,
  StockPoolRowSchema,
} from "#shared/stock/pools.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { serializeWire } from "#shared/stock/wire.ts";

const poolBodies = apiBodyPair(apiFieldsOf(STOCK_SYSTEM.fields.pool));

/** Stock pool Admin API contract and child listing link routes. */
export const stockPoolApi = {
  children: {
    listings: listingLinkChildApi(StockPoolListingRowSchema),
  },
  createBodySchema: poolBodies.create,
  custom: {
    listings: {
      method: "GET" as const,
      responseSchema: v.object({
        listings: v.array(StockPoolListingRowSchema),
      }),
      subpath: ":poolId/listings",
    },
  },
  feature: STOCK_SYSTEM.feature,
  fields: STOCK_SYSTEM.fields.pool,
  updateBodySchema: poolBodies.update,
} as const;

/** Response envelope for `POST /api/admin/stock-allocations`. */
export const StockAllocationCreateResponseSchema = v.object({
  accessory_allocations: v.array(StockAllocationRowSchema),
  allocation: StockAllocationRowSchema,
  replayed: v.boolean(),
});

/** 409 conflict body when a kit allocation hits blocked required accessories. */
export const StockAllocationKitConflictSchema = v.object({
  blockers: v.array(StockAllocationBlockerSchema),
  code: v.literal("kit_blocked"),
  error: v.string(),
});

/** Response envelope for `POST /api/admin/stock-allocations/:allocationId/transition`. */
export const StockAllocationTransitionResponseSchema = v.object({
  allocation: StockAllocationRowSchema,
  warnings: v.array(StockAllocationWarningSchema),
});

/** Stock allocation Admin API contract. */
export const stockAllocationApi = {
  createBodySchema: CreateStockAllocationBodySchema,
  custom: {
    transition: {
      bodySchema: STOCK_ALLOCATION_MACHINE.TransitionSchema,
      method: "POST" as const,
      responseSchema: StockAllocationTransitionResponseSchema,
      subpath: ":allocationId/transition",
    },
  },
  feature: STOCK_SYSTEM.feature,
  serves: { create: true, get: true, list: true },
} as const;

/** Pool and allocation entries merged into `stockApiResources`. */
export const stockPoolAndAllocationResources = {
  "stock-allocations": {
    ...stockAllocationApi,
    ...resourceTableRow(
      "Allocation",
      "stock-allocations",
      StockAllocationRowSchema,
    ),
  },
  "stock-pools": {
    ...stockPoolApi,
    ...resourceTableRow("Pool", "stock-pools", StockPoolRowSchema),
  },
} as const;

export const wireStockAllocation = serializeWire(StockAllocationRowSchema);
export const wireStockAllocationCreate = serializeWire(
  StockAllocationCreateResponseSchema,
);
export const wireStockAllocationTransition = serializeWire(
  StockAllocationTransitionResponseSchema,
);
export const wireStockForecast = serializeWire(StockForecastResponseSchema);

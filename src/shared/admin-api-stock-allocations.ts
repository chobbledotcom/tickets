// effects: pure
/** Admin JSON API contract for stock pools, stock allocations, and the
 *  future-day warehouse stock forecast. */

import * as v from "valibot";
import { resourceTableRow } from "#shared/admin-api-table-row.ts";
import { apiBodyPair } from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import {
  AllocationTransitionBodySchema,
  CreateStockAllocationBodySchema,
  ReturnLocationOverloadSchema,
  StockAllocationConflictSchema,
  StockAllocationRowSchema,
  StockAllocationWarningSchema,
  TransferHoldBodySchema,
} from "#shared/stock/allocations/wire.ts";
import {
  picklistFilter,
  positiveIdFilter,
} from "#shared/stock/filter-parse.ts";
import type { StockForecast } from "#shared/stock/forecast/compute.ts";
import { StockForecastResponseSchema } from "#shared/stock/forecast/wire.ts";
import {
  listingLinkChildApi,
  listingLinkListApi,
} from "#shared/stock/item-listings.ts";
import { StockAllocationStatusSchema } from "#shared/stock/machines.ts";
import {
  ApproveStockPlanConflictSchema,
  ApproveStockPlanResponseSchema,
} from "#shared/stock/plan/result.ts";
import {
  StockPoolListingRowSchema,
  StockPoolRowSchema,
} from "#shared/stock/pools.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { serializeWire } from "#shared/stock/wire.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const poolBodies = apiBodyPair(apiFieldsOf(STOCK_SYSTEM.fields.pool));

/** Stock pool Admin API contract and child listing link routes. */
export const stockPoolApi = {
  ...resourceTableRow("Pool", "stock-pools", StockPoolRowSchema),
  children: {
    listings: listingLinkChildApi(StockPoolListingRowSchema),
  },
  createBodySchema: poolBodies.create,
  custom: {
    listings: listingLinkListApi("poolId", StockPoolListingRowSchema),
  },
  feature: STOCK_SYSTEM.feature,
  fields: STOCK_SYSTEM.fields.pool,
  updateBodySchema: poolBodies.update,
} as const;

/** Response envelope for `POST /api/admin/stock-allocations`. */
const StockAllocationCreateResponseSchema = v.object({
  accessory_allocations: v.array(StockAllocationRowSchema),
  allocation: StockAllocationRowSchema,
  replayed: v.boolean(),
});

/** Response envelope for `POST /api/admin/stock-allocations/:allocationId/transition`. */
const StockAllocationTransitionResponseSchema = v.object({
  allocation: StockAllocationRowSchema,
  location_overloads: v.optional(v.array(ReturnLocationOverloadSchema)),
  warnings: v.array(StockAllocationWarningSchema),
});

const optionalId = positiveIdFilter(undefined);

/** Stock allocation Admin API contract. */
export const stockAllocationApi = {
  ...resourceTableRow(
    "Allocation",
    "stock-allocations",
    StockAllocationRowSchema,
  ),
  createBodySchema: CreateStockAllocationBodySchema,
  createConflictSchema: StockAllocationConflictSchema,
  createResponseSchema: StockAllocationCreateResponseSchema,
  custom: {
    transferHold: {
      bodySchema: TransferHoldBodySchema,
      conflictSchema: StockAllocationConflictSchema,
      method: "POST",
      responseSchema: StockAllocationCreateResponseSchema,
      subpath: "transfer-hold",
    },
    transition: {
      bodySchema: AllocationTransitionBodySchema,
      conflictSchema: StockAllocationConflictSchema,
      method: "POST",
      responseSchema: StockAllocationTransitionResponseSchema,
      subpath: ":allocationId/transition",
    },
  },
  feature: STOCK_SYSTEM.feature,
  filters: {
    attendeeId: ["attendee_id", optionalId],
    listingAttendeeId: ["listing_attendee_id", optionalId],
    status: ["status", picklistFilter(StockAllocationStatusSchema, undefined)],
    stockItemId: ["stock_item_id", optionalId],
  },
  serves: { create: true, get: true, list: true },
} as const;

/** Pool and allocation entries merged into `stockApiResources`. */
export const stockPoolAndAllocationResources = {
  "stock-allocations": stockAllocationApi,
  "stock-pools": stockPoolApi,
} as const;

export const wireStockAllocation = serializeWire(StockAllocationRowSchema);
export const wireStockAllocationConflict = serializeWire(
  stockAllocationApi.createConflictSchema,
);
export const wireStockAllocationCreate = serializeWire(
  stockAllocationApi.createResponseSchema,
);
export const wireStockAllocationTransition = serializeWire(
  stockAllocationApi.custom.transition.responseSchema,
);
export const wireStockForecast = serializeWire<
  typeof StockForecastResponseSchema,
  StockForecast & { readonly from: DateString; readonly to: DateString }
>(StockForecastResponseSchema);
export const wireApproveStockPlan = serializeWire(
  ApproveStockPlanResponseSchema,
);
export const wireApproveStockPlanConflict = serializeWire(
  ApproveStockPlanConflictSchema,
);

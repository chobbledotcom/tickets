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
  ReviewedDatesSchema,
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
import {
  NonNegativeWholeNumber,
  PositiveWholeNumber,
} from "#shared/stock/primitives.ts";
import { RevisionSchema } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { serializeWire } from "#shared/stock/wire.ts";
import {
  type DateString,
  IsoDateSchema,
} from "#shared/validation/date-string.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";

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

const LossOrderSchema = v.object({
  id: PositiveWholeNumber,
  quantity: PositiveWholeNumber,
  status: StockAllocationStatusSchema,
  window: ReviewedDatesSchema,
});

const LossPreviewSchema = v.object({
  affected_holds: v.array(
    v.object({
      first_day: IsoDateSchema,
      id: PositiveWholeNumber,
      last_day: IsoDateSchema,
      quantity: PositiveWholeNumber,
      revision: RevisionSchema,
    }),
  ),
  affected_orders: v.array(LossOrderSchema),
  affected_ranges: v.array(
    v.object({
      after_shortage: PositiveWholeNumber,
      before_shortage: NonNegativeWholeNumber,
      demand: PositiveWholeNumber,
      end_day: v.nullable(IsoDateSchema),
      start_day: v.nullable(IsoDateSchema),
    }),
  ),
  after_supply: NonNegativeWholeNumber,
  allocation_id: PositiveWholeNumber,
  before_supply: PositiveWholeNumber,
  lost_quantity: PositiveWholeNumber,
  past_orders: v.array(LossOrderSchema),
  preview_token: NonEmptyTextSchema,
  revision: RevisionSchema,
  sku: NonEmptyTextSchema,
  stock_item_id: PositiveWholeNumber,
  undated_orders: v.array(LossOrderSchema),
});

const optionalId = positiveIdFilter(undefined);

const allocationPost = <
  const Path extends string,
  Body extends v.GenericSchema,
  Response extends v.GenericSchema,
>(
  subpath: Path,
  bodySchema: Body,
  responseSchema: Response,
) => ({
  bodySchema,
  conflictSchema: StockAllocationConflictSchema,
  method: "POST" as const,
  responseSchema,
  subpath,
});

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
    lossPreview: {
      conflictSchema: StockAllocationConflictSchema,
      method: "GET",
      responseSchema: LossPreviewSchema,
      subpath: ":allocationId/loss-preview",
    },
    transferHold: allocationPost(
      "transfer-hold",
      TransferHoldBodySchema,
      StockAllocationCreateResponseSchema,
    ),
    transition: allocationPost(
      ":allocationId/transition",
      AllocationTransitionBodySchema,
      StockAllocationTransitionResponseSchema,
    ),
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
export const wireStockAllocationLossPreview = serializeWire(
  stockAllocationApi.custom.lossPreview.responseSchema,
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

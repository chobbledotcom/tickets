// effects: pure
/** Admin JSON API contract for stock pools, stock allocations, and the
 *  future-day warehouse stock forecast. */

import * as v from "valibot";
import { resourceTableRow } from "#shared/admin-api-table-row.ts";
import { picklistOr, singleOr } from "#shared/param-faults.ts";
import { apiBodyPair } from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import {
  CreateStockAllocationBodySchema,
  StockAllocationBlockerSchema,
  StockAllocationRowSchema,
  type StockAllocationWarning,
  StockAllocationWarningSchema,
} from "#shared/stock/allocation-wire.ts";
import {
  filterSpec,
  POSITIVE_WHOLE_NUMBER_RULE,
} from "#shared/stock/filter-parse.ts";
import type { StockForecast } from "#shared/stock/forecast.ts";
import { StockForecastResponseSchema } from "#shared/stock/forecast-wire.ts";
import {
  listingLinkChildApi,
  listingLinkListApi,
} from "#shared/stock/item-listings.ts";
import {
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationStatus,
  StockAllocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  StockPoolListingRowSchema,
  StockPoolRowSchema,
} from "#shared/stock/pools.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { serializeWire } from "#shared/stock/wire.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";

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

const optionalId = filterSpec(
  singleOr(PositiveIntSchema, POSITIVE_WHOLE_NUMBER_RULE, undefined),
  undefined,
);

/** Stock allocation Admin API contract. */
export const stockAllocationApi = {
  ...resourceTableRow(
    "Allocation",
    "stock-allocations",
    StockAllocationRowSchema,
  ),
  createBodySchema: CreateStockAllocationBodySchema,
  createConflictSchema: StockAllocationKitConflictSchema,
  createResponseSchema: StockAllocationCreateResponseSchema,
  custom: {
    transition: {
      bodySchema: STOCK_ALLOCATION_MACHINE.TransitionSchema,
      method: "POST",
      responseSchema: StockAllocationTransitionResponseSchema,
      subpath: ":allocationId/transition",
    },
  },
  feature: STOCK_SYSTEM.feature,
  filters: {
    attendeeId: ["attendee_id", optionalId],
    listingAttendeeId: ["listing_attendee_id", optionalId],
    status: [
      "status",
      filterSpec(picklistOr(StockAllocationStatusSchema, undefined), undefined),
    ],
    stockItemId: ["stock_item_id", optionalId],
  },
  serves: { create: true, get: true, list: true },
} as const;

/** Pool and allocation entries merged into `stockApiResources`. */
export const stockPoolAndAllocationResources = {
  "stock-allocations": stockAllocationApi,
  "stock-pools": stockPoolApi,
} as const;

type StockAllocationWireInput = {
  readonly created: string;
  readonly id: number;
  readonly listingAttendeeId: number;
  readonly quantity: number;
  readonly revision: number;
  readonly status: StockAllocationStatus;
  readonly stockItemId: number;
  readonly updatedAt: string;
};

export const wireStockAllocation = serializeWire<
  typeof StockAllocationRowSchema,
  StockAllocationWireInput
>(StockAllocationRowSchema);
export const wireStockAllocationCreate = serializeWire<
  typeof StockAllocationCreateResponseSchema,
  {
    readonly accessoryAllocations: readonly StockAllocationWireInput[];
    readonly allocation: StockAllocationWireInput;
    readonly replayed: boolean;
  }
>(stockAllocationApi.createResponseSchema);
export const wireStockAllocationTransition = serializeWire<
  typeof StockAllocationTransitionResponseSchema,
  {
    readonly allocation: StockAllocationWireInput;
    readonly warnings: readonly StockAllocationWarning[];
  }
>(stockAllocationApi.custom.transition.responseSchema);
export const wireStockForecast = serializeWire<
  typeof StockForecastResponseSchema,
  StockForecast & { readonly from: DateString; readonly to: DateString }
>(StockForecastResponseSchema);

/**
 * Admin JSON API routes for booking stock allocations
 * (`/api/admin/stock-allocations*`) and the future-day stock forecast
 * (`GET /api/admin/warehouse/forecast`).
 */

import { omit } from "@std/collections";
import * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import {
  getStockAllocation,
  listStockAllocations,
  type StockAllocationListFilters,
} from "#db/stock/allocation-reads.ts";
import { transitionStockAllocations } from "#db/stock/allocation-transitions.ts";
import {
  type AllocateStockError,
  allocateStockToBooking,
  type StockAllocation,
} from "#db/stock/allocations.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { respondStockForecast } from "#routes/admin/stock-forecast.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  StockAllocationKitConflictSchema,
  stockAllocationApi,
  wireStockAllocation,
  wireStockAllocationCreate,
  wireStockAllocationTransition,
  wireStockForecast,
} from "#shared/admin-api-stock-allocations.ts";
import {
  apiFaultText,
  oneOfRule,
  readParam,
  singleOr,
} from "#shared/param-faults.ts";
import {
  formatAllocateError,
  stockAllocationRefusals,
} from "#shared/records/stock-allocations.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import { refusalVerdict } from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { gatedByFeature } from "#shared/rest/resource-feature.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import { allocationCreateFromWire } from "#shared/stock/allocation-wire.ts";
import { POSITIVE_WHOLE_NUMBER_RULE } from "#shared/stock/filter-parse.ts";
import { StockAllocationStatusSchema } from "#shared/stock/machines.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { stockRowBodyRoute } from "./api-stock-links.ts";

const ALLOCATION_RESOURCE = ADMIN_API_RESOURCES["stock-allocations"];
const allocationPolicy = recordJsonPolicy("stockItems");
const forecastPolicy = recordJsonPolicy("stockForecast");
const allocationExistsPrimary = stockRowExistsPrimary(tables.stock_allocations);

const OptionalPositiveIntSpec = singleOr(
  PositiveIntSchema,
  POSITIVE_WHOLE_NUMBER_RULE,
  null,
);
const OptionalStatusSpec = singleOr(
  StockAllocationStatusSchema,
  oneOfRule(StockAllocationStatusSchema),
  null,
);

const wireAllocation = (row: StockAllocation) =>
  wireStockAllocation(omit(row, ["idempotencyKey"]));

const FILTER_INT_KEYS = [
  ["attendee_id", "attendeeId"],
  ["listing_attendee_id", "listingAttendeeId"],
  ["stock_item_id", "stockItemId"],
] as const;

const parseAllocationListFilters = (
  params: URLSearchParams,
): Result<StockAllocationListFilters, string> => {
  const ints = FILTER_INT_KEYS.map(
    ([wire, key]) =>
      [key, readParam(params, wire, OptionalPositiveIntSpec)] as const,
  );
  const badInt = ints.find(([, res]) => !res.ok);
  if (badInt !== undefined && !badInt[1].ok) {
    return errorResult(apiFaultText(badInt[1].error));
  }
  const status = readParam(params, "status", OptionalStatusSpec);
  if (!status.ok) return errorResult(apiFaultText(status.error));
  const idFilters = Object.fromEntries(
    ints.map(([key, res]) => [key, requireSuccess(res) ?? undefined]),
  ) as Pick<
    StockAllocationListFilters,
    "attendeeId" | "listingAttendeeId" | "stockItemId"
  >;
  return okResult({
    ...idFilters,
    status: status.value ?? undefined,
  });
};

const handleListAllocations: RouteHandlerFn = (request) =>
  withAuth(request, allocationPolicy, async () => {
    const parsed = parseAllocationListFilters(
      new URL(request.url).searchParams,
    );
    if (!parsed.ok) return apiErrorResponse(parsed.error);
    const rows = await listStockAllocations(parsed.value);
    return jsonResponse({
      "stock-allocations": rows.map(wireAllocation),
    });
  });

const handleGetAllocation: RouteHandlerFn = (request, params) =>
  withAuth(request, allocationPolicy, async () => {
    const row = await getStockAllocation(params.allocationId as number);
    return row === null
      ? apiFailureResponse(ALLOCATION_RESOURCE.label, { kind: "not-found" })
      : jsonResponse({ allocation: wireAllocation(row) });
  });

const allocationCreateErrorResponse = (
  failure: AllocateStockError,
): Response => {
  const error = formatAllocateError(failure);
  if (failure.code === "kit_blocked") {
    return jsonResponse(
      v.parse(StockAllocationKitConflictSchema, {
        blockers: requireValue(
          failure.blockers,
          "kit_blocked missing blockers",
        ),
        code: "kit_blocked",
        error,
      }),
      409,
    );
  }
  return jsonResponse(
    {
      ...(failure.available !== undefined
        ? { available: failure.available }
        : {}),
      code: failure.code,
      ...(failure.conflictDay ? { conflict_day: failure.conflictDay } : {}),
      error,
      ...(failure.requested !== undefined
        ? { requested: failure.requested }
        : {}),
    },
    stockAllocationRefusals.status(failure.code),
  );
};

const handleCreateAllocation: RouteHandlerFn = (request) =>
  withAuth(request, allocationPolicy, async (_session, body) => {
    const parsed = parseApiBody(stockAllocationApi.createBodySchema, body);
    if (!parsed.ok) return apiErrorResponse(parsed.error);
    const result = await allocateStockToBooking(
      allocationCreateFromWire(parsed.value),
    );
    if (!result.ok) return allocationCreateErrorResponse(result.error);
    return jsonResponse(
      wireStockAllocationCreate({
        accessoryAllocations:
          result.value.accessoryAllocations.map(wireAllocation),
        allocation: wireAllocation(result.value.allocation),
        replayed: result.value.replayed,
      }),
      result.value.replayed ? 200 : 201,
    );
  });

const handleTransitionAllocation: RouteHandlerFn = stockRowBodyRoute(
  {
    exists: allocationExistsPrimary,
    idParam: "allocationId",
    label: ALLOCATION_RESOURCE.label,
    policy: allocationPolicy,
    schema: stockAllocationApi.custom.transition.bodySchema,
  },
  async (id, command) => {
    const moved = await transitionStockAllocations({
      event: command.event,
      targets: [{ id, revision: command.revision }],
    });
    if (!moved.ok) {
      return apiFailureResponse(
        ALLOCATION_RESOURCE.label,
        refusalVerdict(stockAllocationRefusals, moved.error.code),
      );
    }
    const updated = requireValue(
      moved.value.allocations[0],
      "Transition returned no allocation",
    );
    return jsonResponse(
      wireStockAllocationTransition({
        allocation: wireAllocation(updated),
        warnings: moved.value.warnings,
      }),
    );
  },
);

/** Admin JSON API routes for `/api/admin/stock-allocations*`. */
export const stockAllocationApiRoutes = gatedByFeature(ALLOCATION_RESOURCE, {
  "GET /api/admin/stock-allocations": handleListAllocations,
  "GET /api/admin/stock-allocations/:allocationId": handleGetAllocation,
  "POST /api/admin/stock-allocations": handleCreateAllocation,
  "POST /api/admin/stock-allocations/:allocationId/transition":
    handleTransitionAllocation,
});

/** `GET /api/admin/warehouse/forecast?from=YYYY-MM-DD&to=YYYY-MM-DD`. */
export const handleWarehouseForecast: RouteHandlerFn = (request) =>
  withAuth(request, forecastPolicy, () =>
    respondStockForecast(request, {
      onError: (loaded) => apiErrorResponse(loaded.error),
      onOk: (loaded) =>
        jsonResponse(
          wireStockForecast({
            ...loaded.forecast,
            from: loaded.from,
            to: loaded.to,
          }),
        ),
    }),
  );

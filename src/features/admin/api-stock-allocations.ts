/** Admin API for stock allocations and the warehouse forecast. */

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
} from "#db/stock/allocations.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { respondStockForecast } from "#routes/admin/stock-forecast.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  StockAllocationKitConflictSchema,
  stockAllocationApi,
  wireStockAllocation,
  wireStockAllocationCreate,
  wireStockAllocationTransition,
  wireStockForecast,
} from "#shared/admin-api-stock-allocations.ts";
import type { SnakeWord } from "#shared/column-names.ts";
import { apiFaultText } from "#shared/param-faults.ts";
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
import { allocationCreateFromWire } from "#shared/stock/allocation-wire.ts";
import { readStockFilters } from "#shared/stock/filter-parse.ts";
import { stockRowBodyRoute } from "./api-stock-links.ts";

const allocationPolicy = recordJsonPolicy("stockItems");
const forecastPolicy = recordJsonPolicy("stockForecast");
const allocationExistsPrimary = stockRowExistsPrimary(tables.stock_allocations);

const filters = stockAllocationApi.filters satisfies {
  [K in keyof StockAllocationListFilters]-?: readonly [
    SnakeWord<K>,
    {
      readonly schema: v.GenericSchema<string[], StockAllocationListFilters[K]>;
    },
  ];
};

const handleListAllocations: RouteHandlerFn = (request) =>
  withAuth(request, allocationPolicy, async () => {
    const params = new URL(request.url).searchParams;
    const {
      errors: [fault],
      values,
    } = readStockFilters(params, filters);
    if (fault) return apiErrorResponse(apiFaultText(fault));
    const rows = await listStockAllocations(values);
    return jsonResponse({
      [stockAllocationApi.path]: rows.map(wireStockAllocation),
    });
  });

const handleGetAllocation: RouteHandlerFn = (request, params) =>
  withAuth(request, allocationPolicy, async () => {
    const row = await getStockAllocation(params.allocationId as number);
    return row === null
      ? apiFailureResponse(stockAllocationApi.label, { kind: "not-found" })
      : jsonResponse({ allocation: wireStockAllocation(row) });
  });

const allocationCreateErrorResponse = (
  failure: AllocateStockError,
): Response => {
  const { code } = failure;
  const error = formatAllocateError(failure);
  const shortage = code === "insufficient_quantity" ? failure : undefined;
  const day = "conflictDay" in failure ? failure.conflictDay : null;
  const body =
    code === "kit_blocked"
      ? v.parse(StockAllocationKitConflictSchema, { ...failure, error })
      : {
          available: shortage?.available,
          code,
          conflict_day: day ?? undefined,
          error,
          requested: shortage?.requested,
        };
  return jsonResponse(body, stockAllocationRefusals.status(code));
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
      wireStockAllocationCreate(result.value),
      result.value.replayed ? 200 : 201,
    );
  });

const handleTransitionAllocation: RouteHandlerFn = stockRowBodyRoute(
  {
    exists: allocationExistsPrimary,
    idParam: "allocationId",
    label: stockAllocationApi.label,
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
        stockAllocationApi.label,
        refusalVerdict(stockAllocationRefusals, moved.error.code),
      );
    }
    const updated = requireValue(
      moved.value.allocations[0],
      "Transition returned no allocation",
    );
    return jsonResponse(
      wireStockAllocationTransition({
        allocation: updated,
        warnings: moved.value.warnings,
      }),
    );
  },
);

/** Admin JSON API routes for `/api/admin/stock-allocations*`. */
export const stockAllocationApiRoutes = gatedByFeature(stockAllocationApi, {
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

/** Admin API for stock allocations and the warehouse forecast. */

import type * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import {
  getStockAllocation,
  listStockAllocations,
  loadStockAllocationLossImpact,
  type StockAllocationListFilters,
} from "#db/stock/allocations/reads.ts";
import { transitionStockAllocations } from "#db/stock/allocations/transitions.ts";
import {
  allocateStockToBooking,
  commitReviewedStockAssignment,
} from "#db/stock/allocations/writes.ts";
import { approveStockPlan } from "#db/stock/forecast/plan-approve.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { t } from "#i18n";
import { respondStockForecast } from "#routes/admin/stock/forecast.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  stockAllocationApi,
  wireApproveStockPlan,
  wireApproveStockPlanConflict,
  wireStockAllocation,
  wireStockAllocationConflict,
  wireStockAllocationCreate,
  wireStockAllocationLossPreview,
  wireStockAllocationTransition,
  wireStockForecast,
} from "#shared/admin-api-stock-allocations.ts";
import { camelCaseKeys, type SnakeWord } from "#shared/column-names.ts";
import { apiFaultText } from "#shared/param-faults.ts";
import {
  formatAllocateError,
  stockAllocationRefusals,
} from "#shared/records/stock-allocations.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  answerParsed,
  apiEntityGate,
  apiRowBodyRoute,
  jsonReadRoute,
  parseApiBody,
} from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import { apiRefusalResponse } from "#shared/rest/record-failure.ts";
import { gatedByFeature } from "#shared/rest/resource-feature.ts";
import type {
  AllocateStockError,
  ReturnDestinationConflict,
} from "#shared/stock/allocations/rules.ts";
import {
  transferHoldCommandFromWire,
  wireBookingWindow,
} from "#shared/stock/allocations/wire.ts";
import { readStockFilters } from "#shared/stock/filter-parse.ts";
import {
  ApproveStockPlanBodySchema,
  approveStockPlanCommandFromWire,
  planApprovalErrorKey,
} from "#shared/stock/plan/result.ts";

const allocationPolicy = recordJsonPolicy("stockItems");
const allocationExistsPrimary = stockRowExistsPrimary(tables.stock_allocations);
const withAllocation = apiEntityGate(
  getStockAllocation,
  stockAllocationApi.label,
  allocationPolicy,
);

const filters = stockAllocationApi.filters satisfies {
  [K in keyof StockAllocationListFilters]-?: readonly [
    SnakeWord<K>,
    {
      readonly schema: v.GenericSchema<string[], StockAllocationListFilters[K]>;
    },
  ];
};

const handleListAllocations = jsonReadRoute("stockItems", async (request) => {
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
  withAllocation(request, params.allocationId as number, (row) =>
    Promise.resolve(jsonResponse({ allocation: wireStockAllocation(row) })),
  );

type ApiAllocationConflictError =
  | AllocateStockError
  | ReturnDestinationConflict
  | { readonly code: "loss_preview_changed" | "refused" | "stale" };

const conflictWireInput = (failure: ApiAllocationConflictError) => {
  const error = formatAllocateError(failure);
  if (failure.code === "order_changed") {
    return {
      code: failure.code,
      currentDates: wireBookingWindow(failure.currentDates),
      currentOrderQuantity: failure.currentOrderQuantity,
      error,
      expectedDates: wireBookingWindow(failure.expectedDates),
      expectedOrderQuantity: failure.expectedOrderQuantity,
    };
  }
  if ("conflictDay" in failure) {
    const { conflictDay, ...rest } = failure;
    return {
      ...rest,
      ...(conflictDay === null ? {} : { conflictDay }),
      error,
    };
  }
  return { ...failure, error };
};

const allocationCreateErrorResponse = (
  failure: ApiAllocationConflictError,
): Response =>
  jsonResponse(
    wireStockAllocationConflict(conflictWireInput(failure)),
    stockAllocationRefusals.status(failure.code),
  );

const withLossPreview = apiEntityGate(
  loadStockAllocationLossImpact,
  stockAllocationApi.label,
  allocationPolicy,
);

const handleLossPreview: RouteHandlerFn = (request, params) =>
  withLossPreview(request, params.allocationId as number, (preview) => {
    if (preview.kind !== "ready") {
      return Promise.resolve(
        allocationCreateErrorResponse({ code: "refused" }),
      );
    }
    const { allocation, impact, previewToken } = preview;
    return Promise.resolve(
      jsonResponse(
        wireStockAllocationLossPreview({
          ...impact,
          allocationId: allocation.id,
          lostQuantity: allocation.quantity,
          previewToken,
          revision: allocation.revision,
          sku: allocation.sku,
          stockItemId: allocation.stockItemId,
        }),
      ),
    );
  });

const respondAllocationWrite = (
  result: Awaited<ReturnType<typeof allocateStockToBooking>>,
): Response =>
  result.ok
    ? jsonResponse(
        wireStockAllocationCreate(result.value),
        result.value.replayed ? 200 : 201,
      )
    : allocationCreateErrorResponse(result.error);

const allocationBodyRoute =
  <Schema extends v.GenericSchema>(
    schema: Schema,
    respond: (value: v.InferOutput<Schema>) => Promise<Response>,
  ): RouteHandlerFn =>
  (request) =>
    withAuth(request, allocationPolicy, (_session, body) =>
      answerParsed(parseApiBody(schema, body), respond),
    );

const allocationWriteRoute = <Schema extends v.GenericSchema>(
  schema: Schema,
  run: (
    value: v.InferOutput<Schema>,
  ) => ReturnType<typeof allocateStockToBooking>,
): RouteHandlerFn =>
  allocationBodyRoute(schema, async (value) =>
    respondAllocationWrite(await run(value)),
  );

const handleCreateAllocation = allocationWriteRoute(
  stockAllocationApi.createBodySchema,
  (value) => allocateStockToBooking(camelCaseKeys(value)),
);

const handleTransferHold = allocationWriteRoute(
  stockAllocationApi.custom.transferHold.bodySchema,
  (value) => commitReviewedStockAssignment(transferHoldCommandFromWire(value)),
);

const handleTransitionAllocation: RouteHandlerFn = apiRowBodyRoute(
  {
    exists: allocationExistsPrimary,
    label: stockAllocationApi.label,
    policy: allocationPolicy,
    schema: stockAllocationApi.custom.transition.bodySchema,
  },
  async (id, command) => {
    const target = { id, revision: command.revision };
    const destination =
      command.event === "return" && command.expected_location_id !== undefined
        ? {
            expectedLocationId: command.expected_location_id,
            expectedLocationPath: command.expected_location_path,
          }
        : {};
    const moved = await transitionStockAllocations(
      command.event === "mark_lost"
        ? {
            event: command.event,
            expectedPreviewToken: requireValue(
              command.preview_token,
              "mark_lost needs a preview_token",
            ),
            targets: [target],
          }
        : { event: command.event, targets: [{ ...target, ...destination }] },
    );
    if (!moved.ok) {
      return moved.error.code === "notFound" || moved.error.code === "not_yours"
        ? apiRefusalResponse(
            stockAllocationApi.label,
            stockAllocationRefusals,
            moved.error.code,
          )
        : allocationCreateErrorResponse(moved.error);
    }
    const updated = requireValue(
      moved.value.allocations[0],
      "Transition returned no allocation",
    );
    return jsonResponse(
      wireStockAllocationTransition({
        allocation: updated,
        ...(moved.value.locationOverloads.length > 0
          ? { locationOverloads: moved.value.locationOverloads }
          : {}),
        warnings: moved.value.warnings,
      }),
    );
  },
);

/** Admin JSON API routes for `/api/admin/stock-allocations*`. */
export const stockAllocationApiRoutes = gatedByFeature(stockAllocationApi, {
  "GET /api/admin/stock-allocations": handleListAllocations,
  "GET /api/admin/stock-allocations/:allocationId": handleGetAllocation,
  "GET /api/admin/stock-allocations/:allocationId/loss-preview":
    handleLossPreview,
  "POST /api/admin/stock-allocations": handleCreateAllocation,
  "POST /api/admin/stock-allocations/:allocationId/transition":
    handleTransitionAllocation,
  "POST /api/admin/stock-allocations/transfer-hold": handleTransferHold,
});

/** `GET /api/admin/warehouse/forecast?from=YYYY-MM-DD&to=YYYY-MM-DD`. */
export const handleWarehouseForecast = jsonReadRoute(
  "stockForecast",
  (request) =>
    respondStockForecast(new URL(request.url).searchParams, {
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

const respondApprovePlan = (
  saved: Awaited<ReturnType<typeof approveStockPlan>>,
): Response => {
  if (saved.ok) {
    return jsonResponse(
      wireApproveStockPlan(saved.value),
      saved.value.replayed ? 200 : 201,
    );
  }
  if (saved.error.code === "plan_changed") {
    return jsonResponse(
      wireApproveStockPlanConflict({
        code: "plan_changed",
        diffs: saved.error.diffs,
        error: t("stock.plan.error.changed"),
      }),
      409,
    );
  }
  return jsonResponse(
    wireApproveStockPlanConflict({
      code: saved.error.code,
      error: t(planApprovalErrorKey(saved.error.code)),
    }),
    saved.error.code === "warehouse_disabled" ? 403 : 409,
  );
};

/** `POST /api/admin/warehouse/forecast/approve`. */
export const handleWarehouseForecastApprove: RouteHandlerFn =
  allocationBodyRoute(ApproveStockPlanBodySchema, async (raw) =>
    respondApprovePlan(
      await approveStockPlan(approveStockPlanCommandFromWire(raw)),
    ),
  );

/**
 * Warehouse scanner JSON API handlers: atomic idempotent stock item moves
 * (`POST /api/admin/stock-items/:itemId/move`) and inspect reads
 * (`GET /api/admin/warehouse/inspect`). Accessible to `DOOR_ADMIN_LEVELS`.
 */

import type * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { inspectWarehouseRecord } from "#db/stock/scanner-inspect.ts";
import { moveStockItem } from "#db/stock/scanner-ops.ts";
import { t } from "#i18n";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  StockItemMoveResponseSchema,
  WarehouseInspectResponseSchema,
} from "#shared/admin-api-stock.ts";
import {
  apiFaultText,
  oneOfRule,
  readParam,
  requiredSingle,
} from "#shared/param-faults.ts";
import {
  stockItemRecord,
  stockItemRefusals,
} from "#shared/records/stock-items.ts";
import {
  answerParsed,
  apiRowBodyRoute,
  jsonReadRoute,
} from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy, recordWireRow } from "#shared/rest/record-api.ts";
import {
  apiFailureResponse,
  apiRefusalResponse,
} from "#shared/rest/record-failure.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { POSITIVE_WHOLE_NUMBER_RULE } from "#shared/stock/filter-parse.ts";
import { canSendItemEvent } from "#shared/stock/machines.ts";
import { projectMoveResponse } from "#shared/stock/move-receipt.ts";
import {
  type StockTargetKind,
  StockTargetKindSchema,
} from "#shared/stock/targets.ts";
import {
  StockItemMoveCommandSchema,
  serializeWire,
  wireKitSummary,
  wireLocationCapacity,
  wireMoveOverloadConflict,
} from "#shared/stock/wire.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { type AdminSession, isStaffRole } from "#types";

export const STOCK_PRIVATE_KEYS = {
  stock_item: ["scan_token_index", "sku_index"],
  stock_location: ["path_index", "scan_token_index"],
} as const;

export const stockRecordNotFound = (): Response =>
  apiFailureResponse("Stock record", { kind: "not-found" });

const InspectKindSpec = requiredSingle(
  StockTargetKindSchema,
  oneOfRule(StockTargetKindSchema),
);

const InspectIdSpec = requiredSingle(
  PositiveIntSchema,
  POSITIVE_WHOLE_NUMBER_RULE,
);

const wireMoveResponse = serializeWire(StockItemMoveResponseSchema);
const wireInspectResponse = serializeWire(WarehouseInspectResponseSchema);

const parseInspectQuery = (
  params: URLSearchParams,
): Result<{ readonly id: number; readonly kind: StockTargetKind }> => {
  const kind = readParam(params, "kind", InspectKindSpec);
  if (!kind.ok) return errorResult(apiFaultText(kind.error));
  const id = readParam(params, "id", InspectIdSpec);
  if (!id.ok) return errorResult(apiFaultText(id.error));
  return okResult({ id: id.value, kind: kind.value });
};

const wireInspectedRecord = (
  inspected: NonNullable<Awaited<ReturnType<typeof inspectWarehouseRecord>>>,
  session: Pick<AdminSession, "adminLevel">,
) => {
  if (inspected.kind === "stock_item") {
    const staff = isStaffRole(session.adminLevel);
    return wireInspectResponse({
      accessories: inspected.accessories,
      allocatedQuantity: inspected.allocatedQuantity,
      allowedEvents: inspected.allowedEvents.filter((event) =>
        canSendItemEvent(staff, event),
      ),
      attributes: inspected.attributes,
      checkedOutQuantity: inspected.checkedOutQuantity,
      heldQuantity: inspected.heldQuantity,
      item: recordWireRow(inspected.item, STOCK_PRIVATE_KEYS.stock_item),
      kind: "stock_item",
      kitSummary: wireKitSummary(inspected.kitRollup),
      location: inspected.location,
    });
  }
  const capacity = wireLocationCapacity(inspected.capacity);
  return wireInspectResponse({
    allowedEvents: inspected.allowedEvents,
    capacity,
    expectedItems: inspected.expectedItems,
    kind: "stock_location",
    location: {
      ...recordWireRow(inspected.location, STOCK_PRIVATE_KEYS.stock_location),
      capacity,
    },
  });
};

/** Bind a stock-item JSON body route sharing the primary existence probe and label. */
export const stockItemRowBodyRoute = <Schema extends v.GenericSchema>(
  policy: ReturnType<typeof recordJsonPolicy>,
  schema: Schema,
  run: (id: number, body: v.InferOutput<Schema>) => Promise<Response>,
): RouteHandlerFn =>
  apiRowBodyRoute(
    {
      exists: stockRowExistsPrimary(tables.stock_items),
      label: stockItemRecord.api.label,
      policy,
      schema,
    },
    (id, body) => run(id, body),
  );

/** `POST /api/admin/stock-items/:itemId/move` (`DOOR_ADMIN_LEVELS`). */
export const handleStockItemMove: RouteHandlerFn = stockItemRowBodyRoute(
  recordJsonPolicy("stockScanner"),
  StockItemMoveCommandSchema,
  async (id, command) => {
    const moved = await moveStockItem(id, command);
    if (!moved.ok) {
      if (moved.error.kind === "overloaded") {
        return jsonResponse(
          wireMoveOverloadConflict({
            code: "location_overloaded",
            error: t("stock.item.error.location_overloaded", {
              path: moved.error.overload.locationPath,
            }),
            overload: moved.error.overload,
          }),
          409,
        );
      }
      return apiRefusalResponse(
        stockItemRecord.api.label,
        stockItemRefusals,
        moved.error.failure,
      );
    }
    return jsonResponse(
      wireMoveResponse(
        projectMoveResponse({
          currentLocationPath: moved.value.currentLocationPath,
          item: recordWireRow(moved.value.item, STOCK_PRIVATE_KEYS.stock_item),
          locationCapacity: wireLocationCapacity(moved.value.locationCapacity),
          receipt: moved.value.receipt,
          replayed: moved.value.replayed,
        }),
      ),
    );
  },
);

/** `GET /api/admin/warehouse/inspect?kind=stock_item|stock_location&id=:id`. */
export const handleWarehouseInspect = jsonReadRoute(
  "stockScanner",
  (request, session) =>
    answerParsed(
      parseInspectQuery(new URL(request.url).searchParams),
      async ({ id, kind }) => {
        const record = await inspectWarehouseRecord(kind, id);
        return record === null
          ? stockRecordNotFound()
          : jsonResponse(wireInspectedRecord(record, session));
      },
    ),
);

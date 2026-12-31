/**
 * Warehouse scanner JSON API handlers: atomic idempotent stock item moves
 * (`POST /api/admin/stock-items/:itemId/move`) and inspect reads
 * (`GET /api/admin/warehouse/inspect`). Accessible to `DOOR_ADMIN_LEVELS`.
 */

import { tables } from "#db/select/tables.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { inspectWarehouseRecord } from "#db/stock/scanner-inspect.ts";
import { moveStockItem } from "#db/stock/scanner-ops.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { withAuth } from "#features/auth/index.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { t } from "#i18n";
import { adminApiIdParam } from "#shared/admin-api-resources.ts";
import {
  oneOfRule,
  readApiParams,
  requiredSingle,
} from "#shared/param-faults.ts";
import { answerParsed } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy, recordWireRow } from "#shared/rest/record-api.ts";
import { refusalVerdict } from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { POSITIVE_WHOLE_NUMBER_RULE } from "#shared/stock/filter-parse.ts";
import { canSendItemEvent } from "#shared/stock/machines.ts";
import { StockTargetKindSchema } from "#shared/stock/targets.ts";
import {
  StockItemMoveCommandSchema,
  serializeWire,
  wireKitSummary,
  wireLocationCapacity,
  wireMoveOverloadConflict,
} from "#shared/stock/wire.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { type AdminSession, isStaffRole } from "#types";
import { stockRowBodyRoute } from "./api-links.ts";
import {
  StockItemMoveResponseSchema,
  WarehouseInspectResponseSchema,
} from "./api-schema.ts";
import { stockItemRecord, stockItemRefusals } from "./items-record.ts";

export const STOCK_PRIVATE_KEYS = {
  stock_item: ["scan_token_index", "sku_index"],
  stock_location: ["path_index", "scan_token_index"],
} as const;

const parseInspectQuery = readApiParams({
  id: requiredSingle(PositiveIntSchema, POSITIVE_WHOLE_NUMBER_RULE),
  kind: requiredSingle(StockTargetKindSchema, oneOfRule(StockTargetKindSchema)),
});

const wireMoveResponse = serializeWire(StockItemMoveResponseSchema);
const wireInspectResponse = serializeWire(WarehouseInspectResponseSchema);

const wireInspectedRecord = (
  inspected: NonNullable<Awaited<ReturnType<typeof inspectWarehouseRecord>>>,
  session: Pick<AdminSession, "adminLevel">,
) => {
  if (inspected.kind === "stock_item") {
    const staff = isStaffRole(session.adminLevel);
    return wireInspectResponse({
      accessories: inspected.accessories,
      allowedEvents: inspected.allowedEvents.filter((event) =>
        canSendItemEvent(staff, event),
      ),
      attributes: inspected.attributes,
      item: recordWireRow(inspected.item, STOCK_PRIVATE_KEYS.stock_item),
      kind: "stock_item",
      kitSummary: wireKitSummary(inspected.kitRollup),
      location: inspected.location,
      onHandQuantity: inspected.onHandQuantity,
    });
  }
  const capacity = wireLocationCapacity(inspected.capacity);
  return wireInspectResponse({
    allowedEvents: isStaffRole(session.adminLevel)
      ? inspected.allowedEvents
      : [],
    capacity,
    expectedItems: inspected.expectedItems,
    kind: "stock_location",
    location: {
      ...recordWireRow(inspected.location, STOCK_PRIVATE_KEYS.stock_location),
      capacity,
    },
  });
};

/** `POST /api/admin/stock-items/:itemId/move` (`DOOR_ADMIN_LEVELS`). */
export const handleStockItemMove: RouteHandlerFn = stockRowBodyRoute(
  {
    exists: stockRowExistsPrimary(tables.stock_items),
    idParam: adminApiIdParam(stockItemRecord.api.label),
    label: stockItemRecord.api.label,
    policy: recordJsonPolicy("stockScanner"),
    schema: StockItemMoveCommandSchema,
  },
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
      return apiFailureResponse(
        stockItemRecord.api.label,
        refusalVerdict(stockItemRefusals, moved.error.failure),
      );
    }
    return jsonResponse(
      wireMoveResponse({
        item: recordWireRow(moved.value.item, STOCK_PRIVATE_KEYS.stock_item),
        locationCapacity: wireLocationCapacity(moved.value.locationCapacity),
        movedAccessories: moved.value.movedAccessories,
        partialMoves: moved.value.partialMoves.length
          ? moved.value.partialMoves
          : undefined,
        replayed: moved.value.replayed,
        skippedAccessories: moved.value.skippedAccessories,
      }),
    );
  },
);

/** `GET /api/admin/warehouse/inspect?kind=stock_item|stock_location&id=:id`. */
export const handleWarehouseInspect: RouteHandlerFn = (request) =>
  withAuth(request, recordJsonPolicy("stockScanner"), (session) =>
    answerParsed(
      parseInspectQuery(new URL(request.url).searchParams),
      async ({ id, kind }) => {
        const record = await inspectWarehouseRecord(kind, id);
        return record === null
          ? apiErrorResponse("Stock record not found", 404)
          : jsonResponse(wireInspectedRecord(record, session));
      },
    ),
  );

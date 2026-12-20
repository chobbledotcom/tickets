/**
 * Warehouse scanner JSON API handlers: atomic idempotent stock item moves
 * (`POST /api/admin/stock-items/:itemId/move`) and inspect reads
 * (`GET /api/admin/warehouse/inspect`). Accessible to `DOOR_ADMIN_LEVELS`.
 */

import { tables } from "#db/select/tables.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { inspectWarehouseRecord } from "#db/stock/scanner-inspect.ts";
import { moveStockItem } from "#db/stock/scanner-ops.ts";
import { t } from "#i18n";
import { stockRowBodyRoute } from "#routes/admin/api-stock-links.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  ADMIN_API_RESOURCES,
  adminApiIdParam,
} from "#shared/admin-api-resources.ts";
import {
  StockItemMoveResponseSchema,
  stockItemApi,
  stockLocationApi,
  WarehouseInspectResponseSchema,
} from "#shared/admin-api-stock.ts";
import { snakeCaseKeys } from "#shared/column-names.ts";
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
import { fieldProjection } from "#shared/records/write-access.ts";
import { jsonRoute, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { refusalVerdict } from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { POSITIVE_WHOLE_NUMBER_RULE } from "#shared/stock/filter-parse.ts";
import { canSendItemEvent } from "#shared/stock/machines.ts";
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

const STOCK_ACCESS = {
  stock_item: stockItemApi.access,
  stock_location: stockLocationApi.access,
} as const;

/** Prepare one set of field rules for every stock row in this response. */
export const stockProjection = (kind: StockTargetKind) => {
  const { features, project } = fieldProjection(
    STOCK_ACCESS[kind],
    STOCK_PRIVATE_KEYS[kind],
  );
  return {
    features,
    wireRow: (row: object): Record<string, unknown> =>
      project(snakeCaseKeys(row)),
  };
};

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
):
  | { readonly error: string; readonly ok: false }
  | {
      readonly id: number;
      readonly kind: StockTargetKind;
      readonly ok: true;
    } => {
  const kind = readParam(params, "kind", InspectKindSpec);
  if (!kind.ok) return { error: apiFaultText(kind.error), ok: false };
  const id = readParam(params, "id", InspectIdSpec);
  if (!id.ok) return { error: apiFaultText(id.error), ok: false };
  return { id: id.value, kind: kind.value, ok: true };
};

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
      item: stockProjection(inspected.kind).wireRow(inspected.item),
      kind: "stock_item",
      kitSummary: wireKitSummary(inspected.kitRollup),
      location: inspected.location,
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
      ...stockProjection(inspected.kind).wireRow(inspected.location),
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
    policy: recordJsonPolicy(stockItemApi.custom.move.destination),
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
        item: stockProjection("stock_item").wireRow(moved.value.item),
        locationCapacity: wireLocationCapacity(moved.value.locationCapacity),
        movedAccessories: moved.value.movedAccessories,
        replayed: moved.value.replayed,
        skippedAccessories: moved.value.skippedAccessories,
      }),
    );
  },
);

/** `GET /api/admin/warehouse/inspect?kind=stock_item|stock_location&id=:id`. */
export const handleWarehouseInspect = jsonRoute(
  ADMIN_API_RESOURCES.warehouse.custom.inspect.destination,
  async (session, _body, request) => {
    const query = parseInspectQuery(new URL(request.url).searchParams);
    if (!query.ok) return apiErrorResponse(query.error);
    const record = await inspectWarehouseRecord(query.kind, query.id);
    return record === null
      ? apiErrorResponse("Stock record not found", 404)
      : jsonResponse(wireInspectedRecord(record, session));
  },
);

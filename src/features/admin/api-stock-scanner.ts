/**
 * Warehouse scanner JSON API handlers: atomic idempotent stock item moves
 * (`POST /api/admin/stock-items/:itemId/move`) and single-batch inspect reads
 * (`GET /api/admin/warehouse/inspect`). Accessible to `DOOR_ADMIN_LEVELS`.
 */

import * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { inspectWarehouseRecord } from "#db/stock/scanner-inspect.ts";
import { moveStockItem } from "#db/stock/scanner-ops.ts";
import { t } from "#i18n";
import { stockRowBodyRoute } from "#routes/admin/api-stock-links.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { adminApiIdParam } from "#shared/admin-api-resources.ts";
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
import { recordJsonPolicy, recordWireRow } from "#shared/rest/record-api.ts";
import { refusalVerdict } from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { POSITIVE_WHOLE_NUMBER_RULE } from "#shared/stock/filter-parse.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
import {
  StockItemMoveBodySchema,
  serializeWire,
  wireKitSummary,
  wireLocationCapacity,
  wireMoveOverloadConflict,
} from "#shared/stock/wire.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { type AdminSession, STAFF_ADMIN_LEVELS } from "#types";

export const STOCK_PRIVATE_KEYS = {
  stock_item: ["scan_token_index", "sku_index"],
  stock_location: ["path_index", "scan_token_index"],
} as const;

/** Whether `session` belongs to staff (`owner` or `manager`). */
export const isStaffSession = (
  session: Pick<AdminSession, "adminLevel">,
): boolean =>
  (STAFF_ADMIN_LEVELS as readonly string[]).includes(session.adminLevel);

const StockTargetKindSchema = v.picklist(
  Object.keys(STOCK_TARGETS) as [StockTargetKind, ...StockTargetKind[]],
);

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
    const staff = isStaffSession(session);
    return wireInspectResponse({
      accessories: inspected.accessories,
      allowedEvents: staff
        ? inspected.allowedEvents
        : inspected.allowedEvents.filter((event) => event !== "retire"),
      attributes: inspected.attributes,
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

/** `POST /api/admin/stock-items/:itemId/move` (`DOOR_ADMIN_LEVELS`). */
export const handleStockItemMove: RouteHandlerFn = stockRowBodyRoute(
  {
    exists: stockRowExistsPrimary(tables.stock_items),
    idParam: adminApiIdParam(stockItemRecord.api.label),
    label: stockItemRecord.api.label,
    policy: recordJsonPolicy("stockScanner"),
    schema: StockItemMoveBodySchema,
  },
  async (id, parsed) => {
    const moved = await moveStockItem(id, {
      allowOverload: parsed.allow_overload ?? false,
      idempotencyKey: parsed.idempotency_key,
      includeAccessories: parsed.include_accessories ?? false,
      locationId: parsed.location_id,
      revision: parsed.revision,
    });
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
        replayed: moved.value.replayed,
        skippedAccessories: moved.value.skippedAccessories,
      }),
    );
  },
);

/** `GET /api/admin/warehouse/inspect?kind=stock_item|stock_location&id=:id`. */
export const handleWarehouseInspect: RouteHandlerFn = (request) =>
  withAuth(request, recordJsonPolicy("stockScanner"), async (session) => {
    const query = parseInspectQuery(new URL(request.url).searchParams);
    if (!query.ok) return apiErrorResponse(query.error);
    const record = await inspectWarehouseRecord(query.kind, query.id);
    return record === null
      ? apiErrorResponse("Stock record not found", 404)
      : jsonResponse(wireInspectedRecord(record, session));
  });

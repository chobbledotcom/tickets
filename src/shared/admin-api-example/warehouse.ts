/**
 * The doc entries for warehouse-wide admin API endpoints: QR scan resolution,
 * printable label generation, and warehouse settings.
 */

import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { stockHoldApi, stockItemApi } from "#shared/admin-api-stock.ts";
import { generateQrSvg } from "#shared/qr.ts";
import {
  DEFAULT_LABEL_PRESET,
  LABELS_PER_PAGE,
  STOCK_LABEL_PRESETS,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";
import { StockLabelPresetIdSchema } from "#shared/stock/primitives.ts";
import {
  wireWarehouseLabels,
  wireWarehouseScanResult,
} from "#shared/stock/wire.ts";
import {
  customRouteDoc,
  type DocsView,
  type EndpointDoc,
  shownFor,
} from "./endpoint-doc.ts";
import {
  stockItemDocs,
  stockLocationDocs,
  WAREHOUSE_DOC_FIXTURES,
} from "./stock.ts";
import {
  APPROVE_PLAN_BODY_EXAMPLE,
  APPROVE_PLAN_RESPONSE_EXAMPLE,
  FORECAST_EXAMPLE,
  stockAllocationDocs,
  stockPoolDocs,
} from "./stock-allocations.ts";

const WAREHOUSE_RESOURCE = ADMIN_API_RESOURCES.warehouse;
const EXAMPLE_ITEM_SCAN_URL = stockScanUrl(
  "example.com",
  "stock_item",
  WAREHOUSE_DOC_FIXTURES.itemScanToken,
);
const EXAMPLE_ITEM_SCAN_BASE = {
  code: WAREHOUSE_DOC_FIXTURES.item.sku,
  id: WAREHOUSE_DOC_FIXTURES.item.id,
  kind: "stock_item" as const,
  name: WAREHOUSE_DOC_FIXTURES.item.name,
  scanToken: WAREHOUSE_DOC_FIXTURES.itemScanToken,
  scanUrl: EXAMPLE_ITEM_SCAN_URL,
};

const warehouseDoc = customRouteDoc(WAREHOUSE_RESOURCE.path);

const warehouseEndpointDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(WAREHOUSE_RESOURCE, [
    warehouseDoc(
      WAREHOUSE_RESOURCE.custom.scan,
      "Resolve a QR scan URL, compact token (whi:/whl:), SKU, or location path passed in ?q=. A plain code that names an item and a location answers 409 with both in matches",
      wireWarehouseScanResult({
        ...EXAMPLE_ITEM_SCAN_BASE,
        path: `/admin/stock/items/${WAREHOUSE_DOC_FIXTURES.item.id}`,
        status: "available",
      }),
    ),
    warehouseDoc(
      WAREHOUSE_RESOURCE.custom.forecast,
      "Read day-by-day stock demand, usable supply, out-of-service supply, shortages, alerts, unassigned orders, and cross-order plan groups for ?from=YYYY-MM-DD&to=YYYY-MM-DD (default 14 days, max 90 days)",
      FORECAST_EXAMPLE,
    ),
    warehouseDoc(
      WAREHOUSE_RESOURCE.custom.approveForecast,
      "Approve one complete suggestion. Send booking_ids, review and picks from the same group. Include each order once in booking_ids. The server checks those picks against all affected orders, kit requirements, stock and holds. A new day or an unrelated edit alone does not cancel approval. The response is 201 on approval or 200 on exact replay. A 409 response reports invalid_plan for an incomplete or excess request, idempotency_conflict for a different replay, or plan_changed with before and after details. If Warehouse is off, the server returns 403 warehouse_disabled.",
      APPROVE_PLAN_RESPONSE_EXAMPLE,
      APPROVE_PLAN_BODY_EXAMPLE,
    ),
    warehouseDoc(
      WAREHOUSE_RESOURCE.custom.inspect,
      "Inspect one stock item or location (?kind=stock_item|stock_location&id=) for warehouse scanning and bin audits",
      {
        accessories: [],
        allocated_quantity: 0,
        allowed_events: [
          "check_out",
          "dispatch_transfer",
          "report_damaged",
          "report_missing",
          "retire",
          "start_maintenance",
        ],
        attributes: [],
        checked_out_quantity: 0,
        held_quantity: 0,
        item: WAREHOUSE_DOC_FIXTURES.item,
        kind: "stock_item",
        kit_summary: WAREHOUSE_DOC_FIXTURES.kitSummary,
        location: WAREHOUSE_DOC_FIXTURES.location,
      },
    ),
    warehouseDoc(
      WAREHOUSE_RESOURCE.custom.labels,
      `Generate QR labels with inline SVG for an item (source=item&id=&include_kit=0|1), a location (source=location&id=&include_children=0|1), all locations (source=locations), or the filtered stock items list (source=items), with preset ${StockLabelPresetIdSchema.options.join(", ")}. Each response holds up to ${LABELS_PER_PAGE} labels: ask for the next with page=2`,
      wireWarehouseLabels({
        labels: [
          {
            ...EXAMPLE_ITEM_SCAN_BASE,
            subtitle: WAREHOUSE_DOC_FIXTURES.locationPath,
            svg: generateQrSvg(EXAMPLE_ITEM_SCAN_URL),
          },
        ],
        page: 1,
        pageCount: 1,
        preset: STOCK_LABEL_PRESETS[DEFAULT_LABEL_PRESET],
        total: 1,
      }),
    ),
    warehouseDoc(
      WAREHOUSE_RESOURCE.custom.settings,
      "Read warehouse settings",
      { warehouse_settings: { reserved_ready_for_kit: false } },
    ),
    warehouseDoc(
      WAREHOUSE_RESOURCE.custom.updateSettings,
      "Update warehouse settings (owner only)",
      { warehouse_settings: { reserved_ready_for_kit: true } },
      { reserved_ready_for_kit: true },
    ),
  ]);

const hold = {
  allocation_id: null,
  first_day: "2099-06-12",
  held_for: "Alice",
  id: 7,
  last_day: "2099-06-14",
  outcome: "open",
  quantity: 1,
  revision: 1,
  stock_item_id: WAREHOUSE_DOC_FIXTURES.item.id,
} as const;

const holdDoc = customRouteDoc(stockHoldApi.path);
const holdDocs = (view: DocsView) =>
  shownFor(view)(stockHoldApi, [
    holdDoc(
      {
        bodySchema: stockHoldApi.createBodySchema,
        method: "POST",
        responseSchema: stockHoldApi.createResponseSchema,
        subpath: "",
      },
      "Hold a quantity from today through last_day (YYYY-MM-DD) in the site time zone. Send the item revision and quantity. Use 1 for a unit. A new hold returns 201. An exact retry returns 200 with the saved hold. The outcome stays open after last_day unless you released the hold. Use the live holds list to check availability. A different request with the same key returns 409. If the quantity exceeds free stock, 409 gives available and conflict_day, the first day with that minimum.",
      { hold, replayed: false },
      {
        held_for: hold.held_for,
        idempotency_key: "hold-tents-alice-01",
        last_day: hold.last_day,
        quantity: hold.quantity,
        revision: WAREHOUSE_DOC_FIXTURES.item.revision,
        stock_item_id: hold.stock_item_id,
      },
    ),
    customRouteDoc(ADMIN_API_RESOURCES["stock-items"].path)(
      stockItemApi.custom.holds,
      "List live holds for a stock item.",
      { holds: [hold] },
    ),
    holdDoc(
      stockHoldApi.custom.release,
      "Release a live hold. Send the hold revision, not the item revision.",
      { hold: { ...hold, outcome: "released", revision: 2 } },
      { revision: hold.revision, stock_item_id: hold.stock_item_id },
    ),
  ]);

export const warehouseDocs = (view: DocsView): EndpointDoc[] => [
  ...stockItemDocs(view),
  ...holdDocs(view),
  ...stockLocationDocs(view),
  ...stockPoolDocs(view),
  ...stockAllocationDocs(view),
  ...warehouseEndpointDocs(view),
];

/**
 * The doc entries for warehouse-wide admin API endpoints: QR scan resolution,
 * printable label generation, and warehouse settings.
 */

import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { generateQrSvg } from "#shared/qr.ts";
import {
  DEFAULT_LABEL_PRESET,
  LABELS_PER_PAGE,
  STOCK_LABEL_PRESETS,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";
import { StockLabelPresetIdSchema } from "#shared/stock/primitives.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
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
import { stockHoldDocs } from "./stock-holds.ts";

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
        allowed_events: STOCK_SYSTEM.machines.item.eventsFrom("available"),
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

/** All warehouse admin API endpoint docs. */
export const warehouseDocs = (view: DocsView): EndpointDoc[] => [
  ...stockItemDocs(view),
  ...stockLocationDocs(view),
  ...stockPoolDocs(view),
  ...stockAllocationDocs(view),
  ...stockHoldDocs(view),
  ...warehouseEndpointDocs(view),
];

/**
 * The doc entries for warehouse-wide admin API endpoints: QR scan resolution,
 * printable label generation, and warehouse settings.
 */

import * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { generateQrSvg } from "#shared/qr.ts";
import {
  DEFAULT_LABEL_PRESET,
  STOCK_LABEL_PRESETS,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";
import {
  WarehouseSettingsResponseSchema,
  WarehouseSettingsSchema,
  wireWarehouseLabels,
  wireWarehouseScanResult,
} from "#shared/stock/wire.ts";
import {
  type DocsView,
  type EndpointDoc,
  json,
  shownFor,
} from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";
import {
  stockItemDocs,
  stockLocationDocs,
  WAREHOUSE_DOC_FIXTURES,
} from "./stock.ts";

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

const warehouseGetDoc = (
  subpath: string,
  description: string,
  response: unknown,
): EndpointDoc => ({
  description,
  method: "GET",
  path: `/api/admin/${WAREHOUSE_RESOURCE.path}/${subpath}`,
  response: json(response),
});

const warehouseEndpointDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(WAREHOUSE_RESOURCE, [
    warehouseGetDoc(
      WAREHOUSE_RESOURCE.custom.scan.subpath,
      "Resolve a QR scan URL, compact token (whi:/whl:), SKU, or location path passed in ?q=. A plain code that names an item and a location answers 409 with both in matches",
      wireWarehouseScanResult({
        ...EXAMPLE_ITEM_SCAN_BASE,
        path: `/admin/stock/items/${WAREHOUSE_DOC_FIXTURES.item.id}`,
        status: "available",
      }),
    ),
    warehouseGetDoc(
      WAREHOUSE_RESOURCE.custom.labels.subpath,
      "Generate QR labels with inline SVG for an item (source=item&id=&include_kit=0|1), a location (source=location&id=&include_children=0|1), all locations (source=locations), or the filtered stock items list (source=items), with preset thermal_50x25, thermal_62x29, or a4_3x8. Each response holds up to 480 labels: ask for the next with page=2",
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
    warehouseGetDoc(
      WAREHOUSE_RESOURCE.custom.settings.subpath,
      "Read warehouse settings",
      v.parse(WarehouseSettingsResponseSchema, {
        warehouse_settings: { reserved_ready_for_kit: false },
      }),
    ),
    {
      description: "Update warehouse settings (owner only)",
      fields: schemaRows(WarehouseSettingsSchema),
      method: "PUT",
      path: `/api/admin/${WAREHOUSE_RESOURCE.path}/${WAREHOUSE_RESOURCE.custom.updateSettings.subpath}`,
      request: json(
        v.parse(WarehouseSettingsSchema, { reserved_ready_for_kit: true }),
      ),
      response: json(
        v.parse(WarehouseSettingsResponseSchema, {
          warehouse_settings: { reserved_ready_for_kit: true },
        }),
      ),
    },
  ]);

/** All warehouse endpoints (stock items, stock locations, scan, labels, and settings). */
export const warehouseDocs = (view: DocsView): EndpointDoc[] => [
  ...stockItemDocs(view),
  ...stockLocationDocs(view),
  ...warehouseEndpointDocs(view),
];

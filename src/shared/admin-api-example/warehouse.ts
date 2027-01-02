/**
 * The doc entries for warehouse-wide admin API endpoints: QR scan resolution,
 * printable label generation, and warehouse settings.
 */

import {
  stockHoldApi,
  stockItemApi,
  stockPoolApi,
} from "#features/stock/api-schema.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import { generateQrSvg } from "#shared/qr/index.ts";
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
  recordDocsFor,
  shownFor,
} from "./endpoint-doc.ts";
import {
  stockItemDocs,
  stockListingDocs,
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

const warehouseDoc = customRouteDoc(WAREHOUSE_RESOURCE.path);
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
const booking = { attendee_id: 9, listing_attendee_id: 14 };
const item = { quantity: hold.quantity, stock_item_id: hold.stock_item_id };
const request = {
  ...booking,
  ...item,
  checkout: false,
  hold: { id: hold.id, revision: hold.revision },
  include_kit: false,
};
const dates = { first_day: "2099-06-12", last_day: "2099-06-12" };
const review = {
  ...dates,
  booking_quantity: 1,
  items: [{ ...item, sku: WAREHOUSE_DOC_FIXTURES.item.sku }],
  listing_id: 22,
  review_key: "vGl8yyfYgX3DSv69jIQFQ/6mGAvE50i00UaypYZn0rA=",
};
const reservation = {
  ...dates,
  ...item,
  id: 15,
  listing_attendee_id: booking.listing_attendee_id,
  revision: 1,
  status: "reserved",
} as const;

const warnedReservation = (
  revision: number,
  status: "checked_out" | "lost",
) => ({ reservations: [{ ...reservation, revision, status }], warnings: [] });
const lossTarget = { ...booking, reservation_id: reservation.id };
const lossClaim = { reservation_id: reservation.id, revision: 2 };
const lossRevision = { ...lossTarget, revision: 2 };
const reservationDocs = ({ custom }: typeof WAREHOUSE_RESOURCE) => [
  warehouseDoc(
    custom.reservations,
    "Use ?attendee_id=9 to list current booking lines and all saved reservations for one customer. Keep the listing_attendee_id of the line you want.",
    {
      bookings: [
        {
          ...booking,
          date: `${dates.first_day}T12:00:00.000Z`,
          end_at: null,
          listing_id: review.listing_id,
          quantity: review.booking_quantity,
          start_at: null,
        },
      ],
      reservations: [reservation],
    },
  ),
  warehouseDoc(
    custom.reviewReservation,
    "Review the dates and quantity without a write. To transfer a live hold, send its id, revision and full quantity as shown. For free stock, omit hold. Set include_kit to true for all required parts. To reserve and check out all items at once, set checkout to true here and on the reservation request. This also works for a hold transfer. Check each total in items. Both days are inclusive. Two null dates mean until cancellation.",
    review,
    request,
  ),
  warehouseDoc(
    custom.reserve,
    "Send the same request with its review_key. A 201 response lists the new rows. If you send a hold, the reservation replaces it in the same step. A conflict or retry returns 409 with current reservations for that line, including cancelled rows. Check those rows before another review.",
    { reservations: [reservation] },
    { ...request, review_key: review.review_key },
  ),
  warehouseDoc(
    custom.cancelReservation,
    "Cancel the whole quantity on one row. Use its revision, not the item revision. Cancel each kit part separately. Cancellation does not reopen a hold. A stale revision or retry returns 409 with current rows.",
    { reservations: [{ ...reservation, revision: 2, status: "cancelled" }] },
    {
      ...booking,
      reservation_id: reservation.id,
      revision: reservation.revision,
    },
  ),
  warehouseDoc(
    custom.handover,
    "Check out or return 1 to 100 whole reservations on one booking line. Send each reservation_id once with its revision. For item_revision, use the current revision from GET /api/admin/stock-items/:itemId. For check_out, omit destination. For return, send [id, path] for each destination. Choose an active bin for a unit. Use the current location for a batch. A conflict returns 409 with the current rows for that line and changes nothing. A successful return lists overloaded paths in warnings.",
    warnedReservation(2, "checked_out"),
    {
      ...booking,
      action: "check_out",
      targets: [
        { item_revision: 2, reservation_id: reservation.id, revision: 1 },
      ],
    },
  ),
  warehouseDoc(
    custom.reviewLoss,
    "Preview upcoming shortages, affected holds, affected and undated bookings, and past unresolved reservations before marking one checked-out reservation lost. The preview contains no customer names or hold recipients. Send its preview_token to mark-lost. A missing or non-checked-out reservation returns 409 with the current reservations for that line.",
    {
      affected_holds: [],
      affected_orders: [],
      affected_ranges: [],
      after_supply: 0,
      before_supply: 1,
      lost_quantity: 1,
      past_orders: [],
      preview_token: review.review_key,
      ...lossClaim,
      sku: WAREHOUSE_DOC_FIXTURES.item.sku,
      stock_item_id: item.stock_item_id,
      undated_orders: [],
    },
    lossTarget,
  ),
  warehouseDoc(
    custom.markLost,
    "Mark one checked-out reservation lost using the preview_token from loss-preview. A single item becomes Missing and records history. A batch reduces its quantity. A 409 carries error, reservations, and code: loss_preview_changed when reservations, holds, dates, or stock details changed since preview, or refused for a stale revision, wrong status, or wrong owner. A 200 lists any warning entries in warnings with affected_count, sku, and kind (bulk_future_shortage or unit_future_reservations).",
    warnedReservation(3, "lost"),
    { ...lossRevision, preview_token: review.review_key },
  ),
];

const warehouseEndpointDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(WAREHOUSE_RESOURCE, [
    ...reservationDocs(WAREHOUSE_RESOURCE),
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
      WAREHOUSE_RESOURCE.custom.inspect,
      "Inspect one stock item or location (?kind=stock_item|stock_location&id=) for warehouse scanning and bin audits",
      {
        accessories: [],
        allowed_events: [
          "check_out",
          "dispatch_transfer",
          "report_damaged",
          "report_missing",
          "retire",
          "start_maintenance",
        ],
        attributes: [],
        item: WAREHOUSE_DOC_FIXTURES.item,
        kind: "stock_item",
        kit_summary: WAREHOUSE_DOC_FIXTURES.kitSummary,
        location: WAREHOUSE_DOC_FIXTURES.location,
        on_hand_quantity: WAREHOUSE_DOC_FIXTURES.item.quantity,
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
      "Hold a quantity from today through last_day (YYYY-MM-DD) in the site time zone. Send the item revision and quantity. Use 1 for a unit. A new hold returns 201. An exact retry returns 200 with the saved hold. After transfer, the outcome is transferred and allocation_id identifies the reservation. Expiry alone does not change the outcome. Use the live holds list to check availability. A different request with the same key returns 409. If the quantity exceeds free stock, 409 gives available and conflict_day, the first day with that minimum.",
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

const pool = { id: 3, name: "Festival tents" };
const poolDocs = (view: DocsView) => [
  ...recordDocsFor(view.access)(stockPoolApi.path, "a stock pool", {
    createBody: { name: pool.name },
    example: pool,
    updateBody: { name: "Large tents" },
  }),
  ...stockListingDocs(stockPoolApi, pool.id),
];

export const warehouseDocs = (view: DocsView): EndpointDoc[] => [
  ...stockItemDocs(view),
  ...holdDocs(view),
  ...stockLocationDocs(view),
  ...shownFor(view)(stockPoolApi, poolDocs(view)),
  ...warehouseEndpointDocs(view),
];

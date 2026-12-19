/** Stock pool, allocation, and forecast examples for the admin API. */

import * as v from "valibot";
import { adminApiIdParam } from "#shared/admin-api-resources.ts";
import { stockPoolApi } from "#shared/admin-api-stock.ts";
import { stockAllocationApi } from "#shared/admin-api-stock-allocations.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";
import type { StockAllocationRowSchema } from "#shared/stock/allocations/wire.ts";
import type { StockForecastResponseSchema } from "#shared/stock/forecast/wire.ts";
import type {
  StockPoolListingRowSchema,
  StockPoolRowSchema,
} from "#shared/stock/pools.ts";
import {
  customRouteDoc,
  type DocsView,
  type EndpointDoc,
  json,
  recordDocsFor,
  shownFor,
} from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";
import { stockListingChildDocs, WAREHOUSE_DOC_FIXTURES } from "./stock.ts";

const allocationPath = `/api/admin/${stockAllocationApi.path}`;
const forecastDay = "2026-06-13";
const lossToken = "YjPclVVGX9NP8tJymqb3nYTv5+lG7LUkOMax045oZsc=";

/* jscpd:ignore-start -- static API doc example data */
const POOL_CREATE_BODY = { name: "3m Bell Tents" };
const POOL_EXAMPLE = {
  id: 4,
  name: POOL_CREATE_BODY.name,
} satisfies v.InferOutput<typeof StockPoolRowSchema>;

const POOL_LISTING_ROW = {
  listing_id: 3,
  pool_id: POOL_EXAMPLE.id,
  quantity_required: 2,
} satisfies v.InferOutput<typeof StockPoolListingRowSchema>;

const ALLOCATION_FIELDS = {
  listing_attendee_id: 42,
  quantity: 1,
  status: "reserved",
  stock_item_id: WAREHOUSE_DOC_FIXTURES.item.id,
} as const;

const ALLOCATION_CREATE_BODY = {
  ...ALLOCATION_FIELDS,
  idempotency_key: "alloc-booking-42-tent-01",
  include_kit: true,
} satisfies v.InferInput<typeof stockAllocationApi.createBodySchema>;

const ALLOCATION_EXAMPLE = {
  ...ALLOCATION_FIELDS,
  created: "2026-06-12T17:30:00.000Z",
  id: 19,
  revision: 1,
  updated_at: "2026-06-12T17:30:00.000Z",
} satisfies v.InferOutput<typeof StockAllocationRowSchema>;

const PLAN_REVIEW_EXAMPLE = {
  allocations: [],
  bookings: [
    {
      attendee_id: 9,
      listing_attendee_id: ALLOCATION_FIELDS.listing_attendee_id,
      listing_id: 3,
      quantity: 1,
      refunded: false,
      window: { end_day: "2026-06-14", start_day: forecastDay },
    },
  ],
  holds: [],
  item_links: [],
  items: [
    {
      id: WAREHOUSE_DOC_FIXTURES.item.id,
      pool_id: POOL_EXAMPLE.id,
      quantity: 1,
      revision: 1,
      sku: WAREHOUSE_DOC_FIXTURES.item.sku,
      status: "available" as const,
      tracking_mode: "unit" as const,
    },
  ],
  kit_links: [],
  pool_links: [{ ...POOL_LISTING_ROW, quantity_required: 1 }],
  today: "2026-06-12",
};

export const APPROVE_PLAN_BODY_EXAMPLE = {
  booking_ids: [ALLOCATION_FIELDS.listing_attendee_id],
  idempotency_key: "approve-plan-42",
  picks: [
    {
      listing_attendee_id: ALLOCATION_FIELDS.listing_attendee_id,
      quantity: 1,
      stock_item_id: WAREHOUSE_DOC_FIXTURES.item.id,
    },
  ],
  review: PLAN_REVIEW_EXAMPLE,
};

export const APPROVE_PLAN_RESPONSE_EXAMPLE = {
  allocations: [ALLOCATION_EXAMPLE],
  replayed: false,
};

export const FORECAST_EXAMPLE = {
  alert_count: 0,
  bookings_needing_stock: 1,
  days: [
    {
      alerts: [],
      date: forecastDay,
      resources: [
        {
          allocated: 0,
          ...POOL_EXAMPLE,
          kind: "pool" as const,
          needed: 1,
          out_of_service: 0,
          shortage: 0,
          sku: null,
          spare: 0,
          unassigned: 1,
          usable_supply: 1,
        },
      ],
      unassigned_bookings: [
        {
          attendee_id: 9,
          attendee_name: "Alice Smith",
          listing_attendee_id: ALLOCATION_FIELDS.listing_attendee_id,
          listing_name: "Weekend camping",
          unassigned_count: 1,
        },
      ],
    },
  ],
  from: forecastDay,
  out_of_service_items: 0,
  plan_groups: [
    {
      booking_ids: [ALLOCATION_FIELDS.listing_attendee_id],
      dates: [forecastDay],
      group_id: `plan-${ALLOCATION_FIELDS.listing_attendee_id}`,
      notes: [],
      result: {
        kind: "suggested" as const,
        picks: APPROVE_PLAN_BODY_EXAMPLE.picks,
      },
      review: PLAN_REVIEW_EXAMPLE,
    },
  ],
  shortage_days: 0,
  to: forecastDay,
  undated_active_allocations: 0,
  undated_alerts: [],
} satisfies v.InferOutput<typeof StockForecastResponseSchema>;
/* jscpd:ignore-end */

export const stockPoolDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(stockPoolApi, [
    ...recordDocsFor(view.access)(stockPoolApi.path, "a stock pool", {
      createBody: POOL_CREATE_BODY,
      deleteBody: {
        confirm_identifier: POOL_CREATE_BODY.name,
      } satisfies DeleteBody,
      example: POOL_EXAMPLE,
      updateBody: { name: "3m Bell Tents (Standard)" },
    }),
    ...stockListingChildDocs(stockPoolApi, "stock pool", POOL_LISTING_ROW, 3),
  ]);

export const stockAllocationDocs = (view: DocsView): EndpointDoc[] => {
  const filters = Object.values(stockAllocationApi.filters).map(([key]) => key);
  return shownFor(view)(stockAllocationApi, [
    {
      description: `List stock allocations with optional filters (${filters.join(", ")})`,
      method: "GET",
      path: allocationPath,
      response: json(
        v.parse(stockAllocationApi.listSchema, {
          [stockAllocationApi.path]: [ALLOCATION_EXAMPLE],
        }),
      ),
    },
    {
      description: "Read one stock allocation",
      method: "GET",
      path: `${allocationPath}/:${adminApiIdParam(stockAllocationApi.label)}`,
      response: json(
        v.parse(stockAllocationApi.singleSchema, {
          allocation: ALLOCATION_EXAMPLE,
        }),
      ),
    },
    {
      description:
        "Assign a stock item to an order line as reserved or checked_out. Answers 201 for a new assignment and 200 with the surviving live allocation rows when replayed with the same idempotency_key, listing_attendee_id, stock_item_id, quantity, initial status, and include_kit. A mismatched replay, date overlap, physical checkout lock, or insufficient quantity returns 409; blocked kit accessories return 409 with { code: 'kit_blocked', error, blockers }.",
      fields: schemaRows(stockAllocationApi.createBodySchema),
      method: "POST",
      path: allocationPath,
      request: json(
        v.parse(stockAllocationApi.createBodySchema, ALLOCATION_CREATE_BODY),
      ),
      response: json(
        v.parse(stockAllocationApi.createResponseSchema, {
          accessory_allocations: [],
          allocation: ALLOCATION_EXAMPLE,
          replayed: false,
        }),
      ),
    },
    customRouteDoc(stockAllocationApi.path)(
      stockAllocationApi.custom.transferHold,
      "Replace one live hold with a reservation for the same quantity on a reviewed order line. Supply the item revision and the hold ID and revision. The server checks the order and required kit. A new transfer returns 201. An exact retry returns 200 with the current assignments. A stale review or a closed hold returns 409.",
      {
        accessory_allocations: [],
        allocation: ALLOCATION_EXAMPLE,
        replayed: false,
      },
      {
        attendee_id: 9,
        expected_dates: { end_day: "2026-06-14", start_day: forecastDay },
        expected_order_quantity: 1,
        hold_id: 7,
        hold_revision: 1,
        idempotency_key: "transfer-booking-42-tent-01",
        include_kit: true,
        kind: "transfer_hold" as const,
        listing_attendee_id: ALLOCATION_FIELDS.listing_attendee_id,
        quantity: 1,
        revision: 2,
        stock_item_id: ALLOCATION_FIELDS.stock_item_id,
      },
    ),
    customRouteDoc(stockAllocationApi.path)(
      stockAllocationApi.custom.lossPreview,
      "Review a checked-out allocation before you mark it lost. This request does not change stock. The last_day of a hold is inclusive. The end_day of a shortage or order is exclusive. Show the impact before you ask for confirmation.",
      {
        affected_holds: [],
        affected_orders: [],
        affected_ranges: [],
        after_supply: 0,
        allocation_id: ALLOCATION_EXAMPLE.id,
        before_supply: 1,
        lost_quantity: 1,
        past_orders: [],
        preview_token: lossToken,
        revision: 2,
        sku: WAREHOUSE_DOC_FIXTURES.item.sku,
        stock_item_id: ALLOCATION_FIELDS.stock_item_id,
        undated_orders: [],
      },
    ),
    customRouteDoc(stockAllocationApi.path)(
      stockAllocationApi.custom.transition,
      "Use check_out, return, mark_lost or cancel with the current allocation revision. Only mark_lost takes preview_token. Send it and the revision from GET loss-preview after confirmation. On 409 loss_preview_changed, get a new preview and ask again. For return, expected_location_id and expected_location_path check the bin. A change returns 409 return_destination_changed. A successful return reports overloads in location_overloads.",
      {
        allocation: {
          ...ALLOCATION_EXAMPLE,
          revision: 3,
          status: "lost" as const,
        },
        warnings: [],
      },
      { event: "mark_lost" as const, preview_token: lossToken, revision: 2 },
    ),
  ]);
};

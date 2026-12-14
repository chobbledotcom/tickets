/**
 * The doc entries for stock pools (`/api/admin/stock-pools`), booking stock
 * allocations (`/api/admin/stock-allocations`), and the future-day forecast
 * (`GET /api/admin/warehouse/forecast`).
 */

import * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";
import type { StockAllocationRowSchema } from "#shared/stock/allocation-wire.ts";
import type { StockForecastResponseSchema } from "#shared/stock/forecast-wire.ts";
import type {
  StockPoolListingRowSchema,
  StockPoolRowSchema,
} from "#shared/stock/pools.ts";
import {
  childDocBase,
  childWriteDocs,
  customRouteDoc,
  type DocsView,
  type EndpointDoc,
  json,
  recordDocsFor,
  shownFor,
} from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";
import { WAREHOUSE_DOC_FIXTURES } from "./stock.ts";

const POOL_RESOURCE = ADMIN_API_RESOURCES["stock-pools"];
const ALLOCATION_RESOURCE = ADMIN_API_RESOURCES["stock-allocations"];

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

const ALLOCATION_CREATE_BODY = {
  idempotency_key: "alloc-booking-42-tent-01",
  include_kit: true,
  listing_attendee_id: 42,
  quantity: 1,
  status: "reserved" as const,
  stock_item_id: WAREHOUSE_DOC_FIXTURES.item.id,
};

const ALLOCATION_EXAMPLE = {
  created: "2026-06-12T17:30:00.000Z",
  id: 19,
  listing_attendee_id: ALLOCATION_CREATE_BODY.listing_attendee_id,
  quantity: ALLOCATION_CREATE_BODY.quantity,
  revision: 1,
  status: "reserved" as const,
  stock_item_id: ALLOCATION_CREATE_BODY.stock_item_id,
  updated_at: "2026-06-12T17:30:00.000Z",
} satisfies v.InferOutput<typeof StockAllocationRowSchema>;

export const FORECAST_EXAMPLE = {
  alert_count: 0,
  bookings_needing_stock: 1,
  days: [
    {
      alerts: [],
      date: "2026-06-13",
      resources: [
        {
          allocated: 1,
          id: POOL_EXAMPLE.id,
          kind: "pool" as const,
          name: POOL_EXAMPLE.name,
          needed: 2,
          out_of_service: 0,
          shortage: 0,
          sku: null,
          spare: 3,
          unassigned: 1,
          usable_supply: 5,
        },
      ],
      unassigned_bookings: [
        {
          attendee_id: 9,
          attendee_name: "Alice Smith",
          listing_attendee_id: 42,
          listing_name: "Weekend camping",
          unassigned_count: 1,
        },
      ],
    },
  ],
  from: "2026-06-13",
  out_of_service_items: 0,
  shortage_days: 0,
  to: "2026-06-14",
  undated_active_allocations: 0,
} satisfies v.InferOutput<typeof StockForecastResponseSchema>;
/* jscpd:ignore-end */

export const stockPoolDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(POOL_RESOURCE, [
    ...recordDocsFor(view.access)("stock-pools", "a stock pool", {
      createBody: POOL_CREATE_BODY,
      deleteBody: {
        confirm_identifier: POOL_CREATE_BODY.name,
      } satisfies DeleteBody,
      example: POOL_EXAMPLE,
      updateBody: { name: "3m Bell Tents (Standard)" },
    }),
    {
      description: "List listings linked to a stock pool",
      method: "GET",
      path: childDocBase(POOL_RESOURCE, "listings"),
      response: json(
        v.parse(POOL_RESOURCE.custom.listings.responseSchema, {
          listings: [POOL_LISTING_ROW],
        }),
      ),
    },
    ...childWriteDocs([POOL_RESOURCE, "listings"], {
      createBody: {
        listing_id: POOL_LISTING_ROW.listing_id,
        quantity_required: POOL_LISTING_ROW.quantity_required,
      },
      created: { listing: POOL_LISTING_ROW },
      deleteBody: {
        confirm_identifier: "Weekend camping",
      } satisfies DeleteBody,
      desc: [
        "Link a listing to a stock pool",
        "Update the required quantity of a pool listing link",
        "Detach a listing link from a stock pool by confirming its current name",
      ],
      updateBody: { quantity_required: 3 },
      updated: { listing: { ...POOL_LISTING_ROW, quantity_required: 3 } },
    }),
  ]);

export const stockAllocationDocs = (view: DocsView): EndpointDoc[] => {
  const doc = customRouteDoc(ALLOCATION_RESOURCE.path);
  return shownFor(view)(ALLOCATION_RESOURCE, [
    {
      description:
        "List stock allocations with optional filters (attendee_id, listing_attendee_id, stock_item_id, status)",
      method: "GET",
      path: "/api/admin/stock-allocations",
      response: json(
        v.parse(ALLOCATION_RESOURCE.listSchema, {
          "stock-allocations": [ALLOCATION_EXAMPLE],
        }),
      ),
    },
    {
      description: "Read one stock allocation",
      method: "GET",
      path: "/api/admin/stock-allocations/:allocationId",
      response: json(
        v.parse(ALLOCATION_RESOURCE.singleSchema, {
          allocation: ALLOCATION_EXAMPLE,
        }),
      ),
    },
    {
      description:
        "Assign a stock item (and optionally its required kit accessories) to a customer order line as reserved or checked_out. Supports idempotency_key for safe retries and returns 409 on date overlap, physical checkout lock, insufficient quantity, or blocked kit accessories",
      fields: schemaRows(ALLOCATION_RESOURCE.createBodySchema),
      method: "POST",
      path: "/api/admin/stock-allocations",
      request: json(ALLOCATION_CREATE_BODY),
      response: json({
        accessory_allocations: [],
        allocation: ALLOCATION_EXAMPLE,
        replayed: false,
      }),
    },
    doc(
      ALLOCATION_RESOURCE.custom.transition,
      "Move a stock allocation through check_out, return, mark_lost, or cancel. Requires the allocation's current revision",
      {
        allocation: {
          ...ALLOCATION_EXAMPLE,
          revision: 2,
          status: "checked_out" as const,
        },
        warnings: [],
      },
      { event: "check_out" as const, revision: 1 },
    ),
  ]);
};

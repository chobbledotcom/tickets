/**
 * Shared helpers for stock pool, allocation, forecast, and delivery black-box
 * tests. Every helper reaches the app through its admin JSON API or HTML forms.
 */

import { expect } from "@std/expect";
import * as v from "valibot";
import { t } from "#i18n";
import {
  STOCK_ALLOCATION_FAILURE_STATUS,
  type StockAllocationFailure,
} from "#shared/stock/allocations.ts";
import type {
  AllocationCreateStatus,
  StockAllocationEvent,
} from "#shared/stock/machines.ts";
import type { Answer, Api } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import {
  addedThrough,
  addListing,
  type SeededListing,
} from "#test/blackbox/seed.ts";
import { type StockRoom, stockRoom } from "#test/blackbox/stock-items.ts";
import { listedRows } from "#test/blackbox/stock-locations.ts";
import { pageRegion } from "#test-utils/test-browser/parsing.ts";

export const POOLS_PATH = "/api/admin/stock-pools";
export const POOLS_LIST = "/admin/stock/pools";
export const ALLOC_PATH = "/api/admin/stock-allocations";
export const FORECAST_API = "/api/admin/warehouse/forecast";
export const FORECAST_PAGE = "/admin/stock/forecast";
export const ALLOC_TRANSITION_HTML = "/admin/stock/allocations/transition";

export const PoolRow = v.strictObject({
  id: v.number(),
  name: v.string(),
});
export type PoolRow = v.InferOutput<typeof PoolRow>;

export const AllocationRow = v.strictObject({
  created: v.string(),
  id: v.number(),
  listing_attendee_id: v.number(),
  quantity: v.number(),
  revision: v.number(),
  status: v.string(),
  stock_item_id: v.number(),
  updated_at: v.string(),
});
export type AllocationRow = v.InferOutput<typeof AllocationRow>;

const PoolAnswer = v.object({ pool: PoolRow });
const AllocationCreateAnswer = v.object({
  accessory_allocations: v.array(AllocationRow),
  allocation: AllocationRow,
  replayed: v.boolean(),
});
const AllocationTransitionAnswer = v.object({
  allocation: AllocationRow,
  warnings: v.array(v.looseObject({ kind: v.string() })),
});

export const listedPools = listedRows(POOLS_PATH, "stock-pools", PoolRow);

export const listedAllocations = (
  api: Api,
  query = "",
): Promise<AllocationRow[]> =>
  listedRows(`${ALLOC_PATH}${query}`, "stock-allocations", AllocationRow)(api);

/** Add one stock pool through the admin API. */
export const addPool = async (api: Api, name: string): Promise<PoolRow> => {
  const answer = await api.post(POOLS_PATH, { name });
  expect([answer.status, answer.body]).toEqual([201, answer.body]);
  return v.parse(PoolAnswer, answer.body).pool;
};

/** Delete one stock pool through the admin API. */
export const deletePool = (
  api: Api,
  id: number,
  confirm_identifier: string,
): Promise<Answer> =>
  // single-assignment-ignore: the API client sends a DELETE request
  api.delete(`${POOLS_PATH}/${id}`, { confirm_identifier });

/** Link one stock pool to one listing with a required quantity. */
export const linkPoolListing = async (
  api: Api,
  poolId: number,
  listingId: number,
  quantity_required = 1,
): Promise<Answer> =>
  api.post(`${POOLS_PATH}/${poolId}/listings`, {
    listing_id: listingId,
    quantity_required,
  });

/** Link one stock item directly to one listing with a required quantity. */
export const linkItemListing = async (
  api: Api,
  itemId: number,
  listingId: number,
  quantity_required = 1,
): Promise<Answer> =>
  api.post(`/api/admin/stock-items/${itemId}/listings`, {
    listing_id: listingId,
    quantity_required,
  });

/** Add a daily hire listing through the admin API. */
export const addDailyListing = (
  api: Api,
  name: string,
  extra: Record<string, unknown> = {},
): Promise<SeededListing> =>
  addListing(api, {
    bookable_days: [
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ],
    listing_type: "daily",
    max_attendees: 10,
    max_quantity: 5,
    maximum_days_after: 365,
    minimum_days_before: 0,
    name,
    ...extra,
  });

/** Book one attendee line through the admin API and read its booking line id
 *  from the Attendee Stock tab form. */
export const bookAttendeeLine = async (
  api: Api,
  app: App,
  input: {
    readonly date?: string;
    readonly durationDays?: number;
    readonly email?: string;
    readonly listingId: number;
    readonly name: string;
    readonly quantity?: number;
  },
): Promise<{
  readonly attendeeId: number;
  readonly listingAttendeeId: number;
  readonly ticketToken: string;
}> => {
  const answer = await api.post("/api/admin/attendees", {
    email:
      input.email ??
      `${input.name.toLowerCase().replace(/\s+/g, ".")}@example.test`,
    lines: [
      {
        ...(input.date === undefined ? {} : { date: input.date }),
        ...(input.durationDays === undefined
          ? {}
          : { durationDays: input.durationDays }),
        listingId: input.listingId,
        quantity: input.quantity ?? 1,
      },
    ],
    name: input.name,
  });
  expect([answer.status, answer.body]).toEqual([201, answer.body]);
  const { attendee } = v.parse(
    v.object({
      attendee: v.looseObject({ id: v.number(), ticket_token: v.string() }),
    }),
    answer.body,
  );
  const attendeeId = attendee.id;
  const page = await app.get(`/admin/attendees/${attendeeId}/stock`);
  expect(page.status).toBe(200);
  const inputEl = pageRegion(
    page,
    'input[name="listingAttendeeId"]',
    "booking line id input",
  );
  const listingAttendeeId = Number(inputEl.getAttribute("value"));
  expect(listingAttendeeId).toBeGreaterThan(0);
  return { attendeeId, listingAttendeeId, ticketToken: attendee.ticket_token };
};

/** Post one allocation create body to the admin API. */
export const allocateApi = (
  api: Api,
  body: {
    readonly idempotency_key?: string;
    readonly include_kit?: boolean;
    readonly listing_attendee_id: number;
    readonly quantity?: number;
    readonly status?: AllocationCreateStatus;
    readonly stock_item_id: number;
  },
): Promise<Answer> => api.post(ALLOC_PATH, body);

/** Create one allocation through the admin API and assert 201. */
export const createAllocation = async (
  api: Api,
  body: Parameters<typeof allocateApi>[1],
): Promise<v.InferOutput<typeof AllocationCreateAnswer>> => {
  const answer = await allocateApi(api, body);
  expect([answer.status, answer.body]).toEqual([201, answer.body]);
  return v.parse(AllocationCreateAnswer, answer.body);
};

/** Fire one allocation status event through the admin API. */
export const transitionAllocationApi = (
  api: Api,
  allocationId: number,
  event: StockAllocationEvent,
  revision: number,
): Promise<Answer> =>
  api.post(`${ALLOC_PATH}/${allocationId}/transition`, { event, revision });

/** Fire one allocation status event and assert 200. */
export const moveAllocation = async (
  api: Api,
  allocationId: number,
  event: StockAllocationEvent,
  revision: number,
): Promise<v.InferOutput<typeof AllocationTransitionAnswer>> => {
  const answer = await transitionAllocationApi(
    api,
    allocationId,
    event,
    revision,
  );
  expect([answer.status, answer.body]).toEqual([200, answer.body]);
  return v.parse(AllocationTransitionAnswer, answer.body);
};

/** Status code and translated error for one allocation refusal key. */
export const allocationRefusal = (
  key: Exclude<StockAllocationFailure, "notFound" | "kit_blocked">,
): [number, string] => [
  STOCK_ALLOCATION_FAILURE_STATUS[key],
  t(`stock.allocation.error.${key}`),
];

/** Open a stock room with logistics enabled and create one logistics agent. */
export const stockRoomWithVan = async (
  vanName: string,
): Promise<{ readonly room: StockRoom; readonly vanId: number }> => {
  const room = await stockRoom();
  await room.app.submit("/admin/features/logistics", { enabled: "true" });
  const vanId = await addedThrough(room.app, "/admin/logistics", () =>
    room.app.submit("/admin/logistics", { name: vanName }),
  );
  return { room, vanId };
};

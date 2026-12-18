/** Stock for a hire, through the admin API and the forms that the site offers. */
import { expect } from "@std/expect";
import * as v from "valibot";
import { t } from "#i18n";
import { stockAllocationApi } from "#shared/admin-api-stock-allocations.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { firstOf } from "#shared/required-value.ts";
import {
  type AllocationTransitionTarget,
  type CreateStockAllocationBodySchema,
  StockAllocationConflictSchema,
  StockAllocationRowSchema,
} from "#shared/stock/allocations/wire.ts";
import { StockForecastResponseSchema } from "#shared/stock/forecast/wire.ts";
import type { StockAllocationEvent } from "#shared/stock/machines.ts";
import { StockPoolRowSchema } from "#shared/stock/pools.ts";
import { todayInTz } from "#shared/timezone.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import type { Answer, Api } from "#test/blackbox/api.ts";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import {
  addedThrough,
  addListing,
  type SeededListing,
} from "#test/blackbox/seed.ts";
import { boxText, inputsNamed } from "#test/blackbox/settings.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  moveItem,
  PATH,
  type Row,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { listedRows } from "#test/blackbox/stock/locations.ts";
import { createTestAgentSession } from "#test-utils/session.ts";
import { selectForm } from "#test-utils/test-browser/pressing.ts";

export const POOLS_PATH = "/api/admin/stock-pools";
export const POOLS_LIST = "/admin/stock/pools";
export const ALLOC_PATH = "/api/admin/stock-allocations";
export const ALLOC_TRANSITION_HTML = "/admin/stock/allocations/transition";
export const FORECAST_API = "/api/admin/warehouse/forecast";
export const FORECAST_PAGE = "/admin/stock/forecast";
export const SHEET = "/admin/deliveries";
export const SAT = "2026-12-19";
export const SUN = "2026-12-20";
export const today = () => parseDateStringOrThrow(todayInTz("UTC"), "today");

/** Compare with the raw body too. A schema can discard private fields. */
export const wireAnswer = <Schema extends v.GenericSchema>(
  answer: Answer,
  schema: Schema,
  status = 200,
): v.InferOutput<Schema> => {
  expect(answer.status).toBe(status);
  const result = v.parse(schema, answer.body);
  expect(answer.body).toEqual(result);
  return result;
};

export const readForecast = async (api: Api, query = "") =>
  wireAnswer(await api.get(FORECAST_API + query), StockForecastResponseSchema);

export const allocationConflict = (answer: Answer) =>
  wireAnswer(answer, StockAllocationConflictSchema, 409);

const targetPair = ({ id, revision }: AllocationTransitionTarget): string =>
  `${id}:${revision}`;

export const batchTransitionFields = (
  event: StockAllocationEvent,
  rows: readonly AllocationTransitionTarget[],
  extra?: Fields,
): Fields => ({
  allocationId: null,
  event,
  revision: null,
  target: rows.map(targetPair),
  ...extra,
});

// Keep the public keys independent of additions to the production schemas.
const poolRow = v.strictObject(
  v.pick(StockPoolRowSchema, ["id", "name"]).entries,
);
const allocationRow = v.strictObject(
  v.pick(StockAllocationRowSchema, [
    "created",
    "id",
    "listing_attendee_id",
    "quantity",
    "revision",
    "status",
    "stock_item_id",
    "updated_at",
  ]).entries,
);
export const listedPools = listedRows(POOLS_PATH, "stock-pools", poolRow);

export const addPool = async (api: Api, name: string) =>
  wireAnswer(
    await api.post(POOLS_PATH, { name }),
    v.object({ pool: poolRow }),
    201,
  ).pool;

const linkListing =
  (base: string) =>
  (
    api: Api,
    id: number,
    listing_id: number,
    quantity_required = 1,
    confirm_impact?: string,
  ) =>
    api.post(`${base}/${id}/listings`, {
      ...(confirm_impact === undefined ? {} : { confirm_impact }),
      listing_id,
      quantity_required,
    });

export const linkPoolListing = linkListing(POOLS_PATH);
export const linkItemListing = linkListing(PATH);

type Line = { listingAttendeeId: number };
type Item = Pick<Row, "id">;
type Options = Omit<
  v.InferInput<typeof CreateStockAllocationBodySchema>,
  "listing_attendee_id" | "stock_item_id"
>;

export const bookingLines = (page: Page): Line[] => {
  expect(page.status).toBe(200);
  const lines = inputsNamed(page.html, "listingAttendeeId").map((tag) => {
    const listingAttendeeId = Number(boxText(tag, "listingAttendeeId"));
    expect(listingAttendeeId).toBeGreaterThan(0);
    return { listingAttendeeId };
  });
  expect(lines.length).toBeGreaterThan(0);
  return lines;
};

export const bookingLine = (page: Page): Line =>
  firstOf(bookingLines(page), "Expected booking line")[0];

const orders = (api: Api, app: App, daily: SeededListing) => {
  const order = async (
    name: string,
    when: string | SeededListing,
    {
      email,
      quantity = 1,
      durationDays = 1,
    }: {
      email?: string;
      quantity?: number;
      durationDays?: number;
    } = {},
  ) => {
    const line =
      typeof when === "string"
        ? { date: when, durationDays, listingId: daily.id }
        : { listingId: when.id };
    const answer = await api.post("/api/admin/attendees", {
      email: email ?? `${name.toLowerCase().replace(/\s+/g, ".")}@example.test`,
      lines: [{ ...line, quantity }],
      name,
    });
    expect(answer.status).toBe(201);
    const { attendee } = v.parse(
      v.object({
        attendee: v.object({ id: v.number(), ticket_token: v.string() }),
      }),
      answer.body,
    );
    const path = `/admin/attendees/${attendee.id}`;
    return {
      attendeeId: attendee.id,
      path,
      ticketToken: attendee.ticket_token,
    };
  };
  const book = async (...args: Parameters<typeof order>) => {
    const customer = await order(...args);
    const line = bookingLine(await app.get(`${customer.path}/stock`));
    return { ...customer, ...line };
  };
  return { book, order };
};

export const allocations = (api: Api) => {
  const request = (line: Line, item: Item, options: Options = {}) =>
    api.post(ALLOC_PATH, {
      listing_attendee_id: line.listingAttendeeId,
      stock_item_id: item.id,
      ...options,
    } satisfies v.InferInput<typeof CreateStockAllocationBodySchema>);
  const create = async (
    line: Line,
    item: Item,
    options?: Options,
    replay = false,
  ) => {
    const result = wireAnswer(
      await request(line, item, options),
      stockAllocationApi.createResponseSchema,
      replay ? 200 : 201,
    );
    expect(result.replayed).toBe(replay);
    v.parse(allocationRow, result.allocation);
    for (const row of result.accessory_allocations) v.parse(allocationRow, row);
    return result;
  };
  const transition = (
    { id, revision }: AllocationTransitionTarget,
    event: Exclude<StockAllocationEvent, "mark_lost">,
  ) => api.post(`${ALLOC_PATH}/${id}/transition`, { event, revision });
  const move = async (...args: Parameters<typeof transition>) => {
    const result = wireAnswer(
      await transition(...args),
      stockAllocationApi.custom.transition.responseSchema,
    );
    v.parse(allocationRow, result.allocation);
    return result;
  };
  return {
    blockedKit: async (line: Line, item: Item) => {
      const result = wireAnswer(
        await request(line, item, { include_kit: true }),
        StockAllocationConflictSchema.options[0],
        409,
      );
      expect(result.code).toBe("kit_blocked");
      return result.blockers;
    },
    checkOut: async (line: Line, item: Item, quantity = 1) =>
      (await create(line, item, { quantity, status: "checked_out" }))
        .allocation,
    create,
    list: (query = "") =>
      listedRows(
        `${ALLOC_PATH}${query}`,
        "stock-allocations",
        allocationRow,
      )(api),
    move,
    request,
    reserve: async (line: Line, item: Item, quantity = 1) =>
      (await create(line, item, { quantity, status: "reserved" })).allocation,
    transition,
  };
};

export const addDailyListing = (api: Api, name: string, logistics = false) =>
  addListing(api, {
    bookable_days: [...VALID_DAY_NAMES],
    listing_type: "daily",
    max_attendees: 10,
    max_quantity: 5,
    maximum_days_after: 365,
    minimum_days_before: 0,
    name,
    ...(logistics ? { uses_logistics: true } : {}),
  });

const stockRoomOps = (
  room: Awaited<ReturnType<typeof stockRoom>>,
  daily: SeededListing,
) => {
  const { api, app } = room;
  const current = async ({ id }: Item) =>
    savedItem(await api.get(`${PATH}/${id}`));
  const attachAccessory = (
    parent: Item,
    accessory: Item,
    quantity_required: number,
    confirm_impact?: string,
  ) =>
    api.post(`${PATH}/${parent.id}/accessories`, {
      accessory_item_id: accessory.id,
      ...(confirm_impact === undefined ? {} : { confirm_impact }),
      quantity_required,
      required_in_kit: true,
    });
  return {
    ...room,
    ...orders(api, app, daily),
    ...allocations(api),
    attachAccessory,
    bulk: (
      sku: string,
      quantity: number,
      extra?: Partial<Pick<Row, "location_id" | "name" | "weight_g">>,
    ) => addBulkItem(room, { quantity, sku, ...extra }),
    current,
    daily,
    itemEvent: async (item: Item, event: Parameters<typeof moveItem>[2]) => {
      const { revision } = await current(item);
      const answer = await moveItem(api, item.id, event, revision);
      expect(answer.status).toBe(200);
      return savedItem(answer);
    },
    requireAccessory: async (
      parent: Item,
      accessory: Item,
      quantity_required = 1,
    ) => {
      const answer = await attachAccessory(
        parent,
        accessory,
        quantity_required,
      );
      expect(answer.status).toBe(201);
    },
    unit: (
      sku: string,
      extra?: Partial<
        Pick<Row, "location_id" | "name" | "pool_id" | "item_kind" | "weight_g">
      >,
    ) => addItem(api, itemBody(room, { sku, ...extra })),
  };
};

export const hire = async (name: string) => {
  const room = await stockRoom();
  return stockRoomOps(room, await addDailyListing(room.api, name));
};

export const openDeliveryBase = async (
  app: App,
  api: Api,
  listing: string,
  van: string,
) => {
  await app.submit("/admin/features/logistics", { enabled: "true" });
  const daily = await addDailyListing(api, listing, true);
  const addVan = (name: string) =>
    addedThrough(app, "/admin/logistics", () =>
      app.submit("/admin/logistics", { name }),
    );
  const vanId = await addVan(van);
  const session = await createTestAgentSession({
    agentIds: [vanId],
    username: "driver1",
  });
  const assign = async (
    { path }: { path: string },
    id = vanId,
    end = "18:00",
  ) => {
    const result = await app.submit(`${path}/logistics`, {
      logisticsEnd: end ? String(id) : "",
      logisticsEndTime: end,
      logisticsStart: String(id),
      logisticsStartTime: "08:30",
    });
    expect(result.status).toBe(302);
  };
  return {
    ...orders(api, app, daily),
    addVan,
    assign,
    daily,
    driver: createApp(inProcess, session.cookie),
    vanId,
  };
};

export const deliveryRoom = async (listing: string, van: string) => {
  const room = await stockRoom();
  const delivery = await openDeliveryBase(room.app, room.api, listing, van);
  return {
    ...stockRoomOps(room, delivery.daily),
    ...delivery,
  };
};

/** Several buttons post to the same address. Keep the selected form's hidden fields. */
export const pressStock = (
  app: App,
  page: Page,
  label: string,
  fields: Fields = {},
  names: string[] = [],
) => {
  const { action, button, form } = selectForm(page, label, names);
  const pressed = button?.name
    ? { [button.name]: button.getAttribute("value") }
    : {};
  return app.submitPage({ ...page, html: form.outerHTML }, action, {
    ...pressed,
    ...fields,
  });
};

export const markDone = (driver: App, page: Page) =>
  pressStock(driver, page, t("deliveries.mark_done"));

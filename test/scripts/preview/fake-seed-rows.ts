import * as v from "valibot";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { FIELD_FEATURES } from "#shared/rest/field-specs.ts";
import { requireSuccess } from "#shared/result.ts";
import type {
  StatusPlanner,
  StoredStatus,
} from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type {
  KitSummarySchema,
  LocationCapacitySchema,
  StockItemSummarySchema,
} from "#shared/stock/wire.ts";

const EMPTY_MEASURE = { measured_items: 0, total: 0, unmeasured_items: 0 };
const EMPTY_SPACE = { ...EMPTY_MEASURE, packed_inside: 0 };
const EMPTY_CAP_DIM = {
  max: null,
  measured_items: 0,
  overloaded: false,
  percent: null,
  remaining: null,
  unmeasured_items: 0,
  used: 0,
};

export const EMPTY_LOCATION_CAPACITY: v.InferOutput<
  typeof LocationCapacitySchema
> = {
  footprint_cm2: EMPTY_SPACE,
  item_count: 0,
  total_quantity: 0,
  volume_cm3: { ...EMPTY_CAP_DIM, packed_inside: 0 },
  weight_g: EMPTY_CAP_DIM,
};

export const EMPTY_STOCK_SUMMARY: v.InferOutput<typeof StockItemSummarySchema> =
  {
    footprint_cm2: EMPTY_SPACE,
    item_count: 0,
    total_quantity: 0,
    volume_cm3: EMPTY_SPACE,
    weight_g: EMPTY_MEASURE,
  };

export const EMPTY_KIT_SUMMARY: v.InferOutput<typeof KitSummarySchema> = {
  footprint_cm2: EMPTY_SPACE,
  readiness: {
    blocking: [],
    kind: "no_accessories",
    optional_count: 0,
    ready: 0,
    reserved_count: 0,
    total: 0,
  },
  volume_cm3: EMPTY_SPACE,
  weight_g: EMPTY_MEASURE,
};

export type ResourceKind =
  | "attendee"
  | "attribute"
  | "category"
  | "event"
  | "group"
  | "image"
  | "item"
  | "listing"
  | "location"
  | "page"
  | "pool"
  | "review";

export const fakeListingsList = (
  features: ReadonlySet<string>,
  listings: readonly AnyRow[],
) => ({
  admin_level: "owner",
  currency: "GBP",
  features: Object.fromEntries(
    FIELD_FEATURES.map((key) => [key, features.has(key)]),
  ),
  listings,
});

export type AnyRow = Record<string, unknown> & { id: number; name: string };
export type JsonBody = Record<string, unknown>;

/** Plan one stock transition against `row` using `machine`'s own schemas. */
export const planStockTransition = <
  Status extends string,
  Event extends string,
>(
  machine: StatusPlanner<Status, Event> & {
    readonly StatusSchema: v.GenericSchema<unknown, Status>;
    readonly TransitionSchema: v.GenericSchema<
      unknown,
      Parameters<StatusPlanner<Status, Event>["plan"]>[1]
    >;
  },
  row: Record<string, unknown>,
  rawBody: unknown,
): {
  readonly event: Event;
  readonly value: StoredStatus<Status>;
} => {
  const command = v.parse(machine.TransitionSchema, rawBody);
  const value = requireSuccess(
    machine.plan(
      {
        revision: v.parse(v.number(), row.revision),
        status: v.parse(machine.StatusSchema, row.status),
      },
      command,
    ),
    `Unexpected transition refusal for ${command.event}`,
  );
  return { event: command.event, value };
};

export const previewHoldAnswer = (id: number, body: unknown) => {
  const { held_for, last_day, quantity, stock_item_id } = v.parse(
    ADMIN_API_RESOURCES["stock-holds"].createBodySchema,
    body,
  );
  return {
    hold: {
      first_day: "2026-01-01",
      held_for,
      id,
      last_day,
      outcome: "open",
      quantity,
      revision: 1,
      stock_item_id,
    },
    replayed: false,
  };
};

/** Pure row builders for each resource served by `fakeSeedSite`. */
export const seedRowBuilders = (
  dropReviewGroupLink: boolean | undefined,
): Record<ResourceKind, (id: number, body: JsonBody) => AnyRow> => ({
  attendee: (id, body) => {
    const [line] = body.lines as { listingId: number }[];
    return {
      email: body.email as string,
      id,
      listing_id: line!.listingId,
      name: body.name as string,
      quantity: 1,
    };
  },
  attribute: (id, body) => ({
    id,
    name: body.name as string,
    options: [],
    scope: body.scope as string,
  }),
  category: (id, body) => ({
    description: body.description as string,
    group_ids: body.group_ids as number[],
    id,
    listing_ids: body.listing_ids as number[],
    name: body.name as string,
    parent_category_id: body.parent_category_id as number | null,
    slug: (body.name as string).toLowerCase().replaceAll(" ", "-"),
  }),
  event: (id, body) => {
    const event = v.parse(
      ADMIN_API_RESOURCES["service-events"].createBodySchema,
      body,
    );
    const holds = event.holds.map((hold) => ({
      ...hold,
      date: event.date,
      days: event.days,
    }));
    const bookings = holds.map(({ date, listing_id, quantity }) => ({
      date,
      listingId: listing_id,
      quantity,
    }));
    const listingTypes = new Map(
      holds.map(({ listing_id }) => [listing_id, "standard" as const]),
    );
    return {
      ...event,
      costs: [],
      holds,
      id,
      revision: servicingStateRevision({ ...event, bookings, listingTypes }),
    };
  },
  group: (id, body) => ({
    id,
    is_package: false,
    name: body.name as string,
  }),
  image: (id, body) => ({
    alt_text: body.alt_text as string,
    delete_pending: false,
    id,
    items: [],
    name: body.name as string,
    thumb_url: "https://images.example/thumb.png",
    url: "https://images.example/image.png",
  }),
  item: (id, body) => ({
    attribute_option_ids: [],
    height_mm: null,
    length_mm: null,
    pool_id: null,
    width_mm: null,
    ...body,
    id,
    name: body.name as string,
    revision: 1,
    scan_token: `itmTokenFake${id}`,
    status: STOCK_SYSTEM.machines.item.start,
  }),
  listing: (id, body) => ({
    description: body.description as string,
    group_ids: body.group_ids as number[],
    id,
    location: body.location as string,
    name: body.name as string,
    slug: `preview-${id}`,
  }),
  location: (id, body) => {
    const parent = (body.parent_path as string | undefined) ?? "";
    const code = body.code as string;
    return {
      attribute_option_ids: [],
      capacity: EMPTY_LOCATION_CAPACITY,
      inner_height_mm: null,
      inner_length_mm: null,
      inner_width_mm: null,
      max_volume_cm3: null,
      max_weight_g: null,
      notes: "",
      ...body,
      id,
      name: body.name as string,
      parent_path: parent,
      path: parent === "" ? code : `${parent}/${code}`,
      revision: 1,
      scan_token: `locTokenFake${id}`,
      status: STOCK_SYSTEM.machines.location.start,
    };
  },
  page: (id, body) => ({
    content: body.content as string,
    id,
    name: body.name as string,
    parent: null,
    slug: body.slug as string,
  }),
  pool: (id, body) => ({
    id,
    ...v.parse(ADMIN_API_RESOURCES["stock-pools"].createBodySchema, body),
  }),
  review: (id, body) => ({
    date: body.date as string,
    id,
    items: (body.items as { item_id: number; item_type: string }[]).filter(
      (item) => !(dropReviewGroupLink && item.item_type === "group"),
    ),
    name: body.name as string,
    rating: body.rating as number,
    text: body.text as string,
    url: null,
  }),
});

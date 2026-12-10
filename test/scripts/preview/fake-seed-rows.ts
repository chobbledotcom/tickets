import * as v from "valibot";
import { requireSuccess } from "#shared/result.ts";
import type {
  StatusPlanner,
  StoredStatus,
} from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

export type ResourceKind =
  | "attendee"
  | "attribute"
  | "category"
  | "group"
  | "image"
  | "item"
  | "listing"
  | "location"
  | "page"
  | "review";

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
    scope: (body.scope as string | undefined) ?? "listing",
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
  group: (id, body) => ({
    id,
    is_package: false,
    name: body.name as string,
  }),
  image: (id, body) => ({
    alt_text: body.alt_text as string,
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
    width_mm: null,
    ...body,
    id,
    name: body.name as string,
    revision: 1,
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

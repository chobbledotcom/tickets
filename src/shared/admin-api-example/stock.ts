/**
 * The doc entries of the stock locations and stock items resources. The
 * paths and the body fields come from the resource table, and the status
 * example derives from each status machine.
 */

import * as v from "valibot";
import { byId, requiredMapValue } from "#fp";
import {
  ADMIN_API_RESOURCES,
  type AdminApiChild,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";
import type {
  StockImageRowSchema,
  StockNoteRowSchema,
} from "#shared/admin-api-stock.ts";
import { ATTRIBUTE_PREFIX } from "#shared/attribute-filter.ts";
import { withoutKeys } from "#shared/fp-records.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import { requireSuccess } from "#shared/result.ts";
import type { StockItemAccessoryRowSchema } from "#shared/stock/accessories.ts";
import {
  locationCapacities,
  type StockMeasureItem,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import { STOCK_FILTER_PARAM_NAMES } from "#shared/stock/filter-parse.ts";
import { IMPACT_CODE } from "#shared/stock/impact-wire.ts";
import { kitRollupFor } from "#shared/stock/kit-rollup.ts";
import { MAX_STOCK_LINK_QUANTITY } from "#shared/stock/primitives.ts";
import type { StatusPlanner } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  wireKitSummary,
  wireLocationCapacity,
  wireStockSummary,
} from "#shared/stock/wire.ts";
import {
  childDocBase,
  childWriteDocs,
  customRouteDoc,
  type DocsView,
  docKeysOf,
  type EndpointDoc,
  json,
  recordDocsFor,
} from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";
import { ADMIN_API_IMAGE_CREATE_BODY } from "./images.ts";

const STOCK_IMAGE_EXAMPLE = {
  alt_text: "Front view of the equipment",
  id: 12,
  name: "Equipment photo",
  thumb_url: "/image/0b6f3c1e-9a2d-4c8f-b5e7-3d1a8c2f4e60.webp",
  url: "/image/7c4e2a90-5b1d-4f3a-8e6c-9a2b7d5f1c38.webp",
} satisfies v.InferOutput<typeof StockImageRowSchema>;

const STOCK_NOTE_EXAMPLE = {
  created: "2026-06-01T09:30:00.000Z",
  id: 5,
  note: "Checked straps before packing.",
} satisfies v.InferOutput<typeof StockNoteRowSchema>;

const stockAttachmentDocs = (
  path: "stock-items" | "stock-locations",
  one: string,
): EndpointDoc[] => {
  const { custom } = ADMIN_API_RESOURCES[path];
  const doc = customRouteDoc(path);
  return [
    doc(custom.notes, `List notes on ${one}`, { notes: [STOCK_NOTE_EXAMPLE] }),
    doc(
      custom.saveNote,
      `Add a note to ${one}`,
      { note: { id: STOCK_NOTE_EXAMPLE.id, note: STOCK_NOTE_EXAMPLE.note } },
      { note: STOCK_NOTE_EXAMPLE.note },
    ),
    doc(
      custom.deleteNote,
      `Delete a note from ${one}`,
      { status: "ok" },
      { note_id: STOCK_NOTE_EXAMPLE.id },
    ),
    doc(custom.images, `List images linked to ${one}`, {
      images: [STOCK_IMAGE_EXAMPLE],
    }),
    doc(
      custom.saveImages,
      `Replace the ordered images linked to ${one}`,
      { image_ids: [STOCK_IMAGE_EXAMPLE.id] },
      { image_ids: [STOCK_IMAGE_EXAMPLE.id] },
    ),
    doc(
      custom.uploadImage,
      `Upload a new image and link it to ${one}`,
      { image: STOCK_IMAGE_EXAMPLE },
      ADMIN_API_IMAGE_CREATE_BODY,
    ),
  ];
};

/** The documented routes of one stock resource, while the warehouse feature
 *  is on. The delete names the example row, and the update sends the
 *  revision that the caller read. The status example runs `event` through
 *  `machine` from its start status at revision 1. `event` must be an event
 *  of that machine. */
const stockDocs =
  <Status extends string, Event extends string>(
    path: "stock-items" | "stock-locations",
    machine: StatusPlanner<Status, Event> & {
      readonly TransitionSchema: v.GenericSchema;
    },
    one: string,
    createBody: object,
    example: { readonly name: string },
    newName: string,
    event: NoInfer<Event>,
  ) =>
  (view: DocsView): EndpointDoc[] => {
    const resource = ADMIN_API_RESOURCES[path];
    const startRow = withoutKeys(docKeysOf(resource, view.access).hidden)({
      ...example,
      revision: 1,
      status: machine.start,
    });
    const responseKey = resource.label.toLowerCase();
    v.parse(resource.singleSchema, { [responseKey]: startRow });
    const transitionRequest = v.parse(machine.TransitionSchema, {
      event,
      revision: 1,
    });
    const moved = requireSuccess(
      machine.plan(
        { revision: 1, status: machine.start },
        { event, revision: 1 },
      ),
      `Stock docs event ${event} must be permitted from ${machine.start}`,
    );
    return [
      ...recordDocsFor(view.access)(path, one, {
        createBody,
        example: startRow,
        updateBody: { name: newName, revision: 1 } satisfies ApiBody<
          Entry["updateBodySchema"]
        > &
          ApiBody<ItemEntry["updateBodySchema"]>,
        updatedRecord: { revision: 2 },
      }),
      {
        description: `Move ${one} to another status`,
        fields: schemaRows(resource.custom.transition.bodySchema),
        method: "POST",
        path: `/api/admin/${path}/${resource.custom.transition.subpath}`,
        request: json(transitionRequest),
        response: json({
          ...v.parse(resource.singleSchema, {
            [responseKey]: { ...startRow, ...moved },
          }),
          replayed: false,
        }),
      },
      ...stockAttachmentDocs(path, one),
    ];
  };

type Entry = (typeof ADMIN_API_RESOURCES)["stock-locations"];
type ItemEntry = (typeof ADMIN_API_RESOURCES)["stock-items"];

const CREATE_BODY = {
  code: "R03",
  kind: "rack",
  max_weight_g: 250000,
  name: "Rack 3",
  parent_path: "WH1/A",
} satisfies ApiBody<Entry["createBodySchema"]>;

const ITEM_CREATE_BODY = {
  location_id: 7,
  name: "Camping tents",
  quantity: 6,
  sku: "TENTS",
  tracking_mode: "bulk",
  weight_g: 9000,
} as const satisfies ApiBody<ItemEntry["createBodySchema"]>;

const MEASURE_DEFAULTS = {
  heightMm: null,
  lengthMm: null,
  locationId: ITEM_CREATE_BODY.location_id,
  status: "available",
  trackingMode: ITEM_CREATE_BODY.tracking_mode,
  widthMm: null,
} as const;

const EXAMPLE_MEASURE_ITEM: StockMeasureItem = {
  ...MEASURE_DEFAULTS,
  id: 12,
  name: ITEM_CREATE_BODY.name,
  quantity: ITEM_CREATE_BODY.quantity,
  sku: ITEM_CREATE_BODY.sku,
  weightG: ITEM_CREATE_BODY.weight_g,
};

const EXAMPLE_CAPACITY = wireLocationCapacity(
  requiredMapValue(
    locationCapacities(
      [
        {
          id: ITEM_CREATE_BODY.location_id,
          innerHeightMm: null,
          innerLengthMm: null,
          innerWidthMm: null,
          maxVolumeCm3: null,
          maxWeightG: CREATE_BODY.max_weight_g,
          parentId: 4,
        },
      ],
      [EXAMPLE_MEASURE_ITEM],
      [],
    ),
    ITEM_CREATE_BODY.location_id,
  ),
);

const EXAMPLE_LOCATION_SCAN_TOKEN = "locTokenExample000001";
const EXAMPLE_ITEM_SCAN_TOKEN = "itmTokenExample000001";

/** Example location response: a rack inside zone A of site WH1. */
const EXAMPLE = {
  ...CREATE_BODY,
  attribute_option_ids: [],
  capacity: EXAMPLE_CAPACITY,
  id: ITEM_CREATE_BODY.location_id,
  inner_height_mm: null,
  inner_length_mm: null,
  inner_width_mm: null,
  max_volume_cm3: null,
  notes: "",
  parent_id: 4,
  path: "WH1/A/R03",
  scan_token: EXAMPLE_LOCATION_SCAN_TOKEN,
};

export const stockLocationDocs = stockDocs(
  "stock-locations",
  STOCK_SYSTEM.machines.location,
  "a location",
  CREATE_BODY,
  EXAMPLE,
  "Rack 3 (north)",
  "mark_full",
);

/** The batch of tents at location 7. */
const ITEM_EXAMPLE = {
  ...ITEM_CREATE_BODY,
  attribute_option_ids: [],
  description: "",
  height_mm: null,
  id: EXAMPLE_MEASURE_ITEM.id,
  item_kind: "primary",
  length_mm: null,
  pool_id: null,
  scan_token: EXAMPLE_ITEM_SCAN_TOKEN,
  width_mm: null,
};

const ITEM_RESOURCE = ADMIN_API_RESOURCES["stock-items"];

const baseStockItemDocs = stockDocs(
  "stock-items",
  STOCK_SYSTEM.machines.item,
  "a stock item",
  ITEM_CREATE_BODY,
  ITEM_EXAMPLE,
  "Festival tents",
  "check_out",
);

const withImpactRetry = (action: string) =>
  `${action} On 409 ${IMPACT_CODE}, check before_required and after_required in affected_orders. To accept, repeat the same request with the returned confirm_impact. If the impact changes, check the new preview first.`;

const stockChildEndpoints = <
  Child extends string,
  Parent extends AdminApiResource & {
    children: Record<Child, Required<AdminApiChild>>;
    custom: Record<Child, { responseSchema: v.GenericSchema }>;
  },
>(
  parent: Parent,
  child: Child,
  spec: {
    readonly createBody: v.InferInput<
      Parent["children"][Child]["createBodySchema"]
    >;
    readonly deleteName: string;
    readonly desc: readonly [string, string, string, string];
    readonly listResponse: v.InferInput<
      Parent["custom"][Child]["responseSchema"]
    >;
    readonly responseKey: "accessory" | "listing";
    readonly row: object;
    readonly updateBody: object &
      v.InferInput<Parent["children"][Child]["updateBodySchema"]>;
  },
): EndpointDoc[] => [
  {
    description: spec.desc[0],
    method: "GET",
    path: childDocBase(parent, child),
    response: json(
      v.parse(parent.custom[child].responseSchema, spec.listResponse),
    ),
  },
  ...childWriteDocs<Record<Child, Required<AdminApiChild>>>([parent, child], {
    createBody: spec.createBody,
    created: { [spec.responseKey]: spec.row },
    deleteBody: { confirm_identifier: spec.deleteName },
    desc: [
      withImpactRetry(spec.desc[1]),
      withImpactRetry(spec.desc[2]),
      withImpactRetry(spec.desc[3]),
    ],
    updateBody: spec.updateBody,
    updated: { [spec.responseKey]: { ...spec.row, ...spec.updateBody } },
  }),
];

/* jscpd:ignore-start -- static data, not code */
const ACCESSORY_ROW = {
  accessory_item_id: 15,
  packed_inside_parent: true,
  parent_item_id: ITEM_EXAMPLE.id,
  quantity_required: 2,
  required_in_kit: true,
} satisfies v.InferOutput<typeof StockItemAccessoryRowSchema>;

const LISTING_CREATE_BODY = { listing_id: 3, quantity_required: 1 };

const EXAMPLE_ACCESSORY_ITEM: StockMeasureItem = {
  ...MEASURE_DEFAULTS,
  heightMm: 50,
  id: ACCESSORY_ROW.accessory_item_id,
  lengthMm: 200,
  name: "Tent pegs",
  quantity: 10,
  sku: "PEGS",
  weightG: 300,
  widthMm: 30,
};

const EXAMPLE_KIT_SUMMARY = wireKitSummary(
  kitRollupFor(
    EXAMPLE_MEASURE_ITEM.id,
    byId([EXAMPLE_MEASURE_ITEM, EXAMPLE_ACCESSORY_ITEM]),
    [
      {
        accessoryItemId: ACCESSORY_ROW.accessory_item_id,
        packedInsideParent: ACCESSORY_ROW.packed_inside_parent,
        parentItemId: ACCESSORY_ROW.parent_item_id,
        quantityRequired: ACCESSORY_ROW.quantity_required,
        requiredInKit: ACCESSORY_ROW.required_in_kit,
      },
    ],
    false,
  ),
);

const EXAMPLE_ITEM_SUMMARY = wireStockSummary(
  summarizeStockCollection([EXAMPLE_MEASURE_ITEM]),
);
/* jscpd:ignore-end */

const { parent_item_id: _parentItemId, ...ACCESSORY_CREATE_BODY } =
  ACCESSORY_ROW;

const listingExample = <
  Id extends { pool_id: number } | { stock_item_id: number },
>(
  id: Id,
) => {
  const row = { ...LISTING_CREATE_BODY, ...id };
  return { listResponse: { listings: [row] }, row };
};

export const stockListingDocs = (
  parent: typeof ITEM_RESOURCE | (typeof ADMIN_API_RESOURCES)["stock-pools"],
  id: number,
) => {
  const example =
    parent.label === "Pool"
      ? listingExample({ pool_id: id })
      : listingExample({ stock_item_id: id });
  const noun = `a stock ${parent.label.toLowerCase()}`;
  return stockChildEndpoints(parent, "listings", {
    ...example,
    createBody: LISTING_CREATE_BODY,
    deleteName: "Weekend camping",
    desc: [
      `List the listings linked to ${noun}`,
      `Link a listing to ${noun}. The default is 1 unit per booking.`,
      `Change the units per booking. The limit is ${MAX_STOCK_LINK_QUANTITY} for a pool or batch and 1 for a single item.`,
      "Detach the listing. Send its current name in confirm_identifier.",
    ],
    responseKey: "listing",
    updateBody: { quantity_required: 2 },
  });
};

const ITEM_CHILD_ENDPOINTS: EndpointDoc[] = [
  ...stockChildEndpoints(ITEM_RESOURCE, "accessories", {
    createBody: ACCESSORY_CREATE_BODY,
    deleteName: "Tent pegs",
    desc: [
      "List accessories attached to a stock item, its parents, and its kit summary",
      "Attach an accessory to a stock item.",
      "Update the options of an attached accessory link.",
      "Detach an accessory. Send its current name in confirm_identifier.",
    ],
    listResponse: {
      accessories: [ACCESSORY_ROW],
      kit_summary: EXAMPLE_KIT_SUMMARY,
      parents: [],
    },
    responseKey: "accessory",
    row: ACCESSORY_ROW,
    updateBody: { packed_inside_parent: false, quantity_required: 1 },
  }),
  ...stockListingDocs(ITEM_RESOURCE, ITEM_EXAMPLE.id),
];

const visibleStockItem = (
  view: DocsView,
  overrides: {
    location_id?: number;
    revision: number;
    status: "available";
  },
) =>
  v.parse(ITEM_RESOURCE.singleSchema, {
    item: withoutKeys(docKeysOf(ITEM_RESOURCE, view.access).hidden)({
      ...ITEM_EXAMPLE,
      ...overrides,
    }),
  }).item;

const itemMoveDoc = (view: DocsView): EndpointDoc =>
  customRouteDoc("stock-items")(
    ITEM_RESOURCE.custom.move,
    "Move a stock item (and optionally its movable kit accessories) to a destination location. Supports idempotency_key for safe retries and returns 409 location_overloaded unless allow_overload is true",
    {
      item: visibleStockItem(view, {
        location_id: 7,
        revision: 2,
        status: "available",
      }),
      location_capacity: EXAMPLE_CAPACITY,
      moved_accessories: [],
      replayed: false,
      skipped_accessories: [],
    },
    {
      allow_overload: false,
      idempotency_key: "move-tent-01-wh1-a-r03",
      include_accessories: true,
      location_id: 7,
      revision: 1,
    },
  );

const STOCK_FILTERS = STOCK_FILTER_PARAM_NAMES.join(", ");

export const stockItemDocs = (view: DocsView): EndpointDoc[] => {
  const attributes = view.access.features.attributes
    ? `, ${ATTRIBUTE_PREFIX}<id>`
    : "";
  const base = baseStockItemDocs(view).map((endpoint) =>
    endpoint.method === "GET" && endpoint.path === "/api/admin/stock-items"
      ? {
          ...endpoint,
          description: `List stock items and totals. Filters: ${STOCK_FILTERS}${attributes}. Use quantity=on_hand for stock at its location. Repeat status or separate its values with commas. An invalid filter or a repeated single value returns 400`,
          response: json(
            v.parse(ITEM_RESOURCE.listSchema, {
              "stock-items": [
                visibleStockItem(view, { revision: 1, status: "available" }),
              ],
              summary: EXAMPLE_ITEM_SUMMARY,
            }),
          ),
        }
      : endpoint,
  );
  return [...base, itemMoveDoc(view), ...ITEM_CHILD_ENDPOINTS];
};

export const WAREHOUSE_DOC_FIXTURES = {
  item: { ...ITEM_EXAMPLE, revision: 1, status: "available" as const },
  itemFor: (view: DocsView) =>
    visibleStockItem(view, { revision: 1, status: "available" }),
  itemScanToken: EXAMPLE_ITEM_SCAN_TOKEN,
  kitSummary: EXAMPLE_KIT_SUMMARY,
  location: {
    id: EXAMPLE.id,
    name: EXAMPLE.name,
    path: EXAMPLE.path,
    status: "active" as const,
  },
  locationPath: EXAMPLE.path,
} as const;

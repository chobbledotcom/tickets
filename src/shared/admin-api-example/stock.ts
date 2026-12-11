/**
 * The doc entries of the stock locations and stock items resources. The
 * paths and the body fields come from the resource table, and the status
 * example derives from each status machine.
 */

import * as v from "valibot";
import { byId, requiredMapValue } from "#fp";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type {
  StockImageRowSchema,
  StockNoteRowSchema,
} from "#shared/admin-api-stock.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";
import { requireSuccess } from "#shared/result.ts";
import type { StockItemAccessoryRowSchema } from "#shared/stock/accessories.ts";
import {
  locationCapacities,
  type StockMeasureItem,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import type { StockItemListingRowSchema } from "#shared/stock/item-listings.ts";
import { kitRollupFor } from "#shared/stock/kit-rollup.ts";
import type { StatusPlanner } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  WarehouseSettingsResponseSchema,
  WarehouseSettingsSchema,
  wireKitSummary,
  wireLocationCapacity,
  wireStockSummary,
} from "#shared/stock/wire.ts";
import {
  childDocBase,
  childWriteDocs,
  type DocsView,
  type EndpointDoc,
  json,
  recordDocsFor,
  shownFor,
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
  const doc = <
    Route extends {
      readonly bodySchema: v.GenericSchema;
      readonly method: EndpointDoc["method"];
      readonly responseSchema: v.GenericSchema;
      readonly subpath: string;
    },
  >(
    route: Route,
    description: string,
    response: v.InferInput<Route["responseSchema"]>,
    request?: v.InferInput<Route["bodySchema"]>,
  ): EndpointDoc => ({
    description,
    method: route.method,
    path: `/api/admin/${path}/${route.subpath}`,
    response: json(v.parse(route.responseSchema, response)),
    ...(request === undefined
      ? {}
      : {
          fields: schemaRows(route.bodySchema),
          request: json(v.parse(route.bodySchema, request)),
        }),
  });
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
    createBody: { readonly name: string },
    example: object,
    newName: string,
    event: NoInfer<Event>,
  ) =>
  (view: DocsView): EndpointDoc[] => {
    const resource = ADMIN_API_RESOURCES[path];
    const startRow = {
      ...example,
      revision: 1,
      status: machine.start,
    };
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
    return shownFor(view)(resource, [
      ...recordDocsFor(view.access)(path, one, {
        createBody,
        deleteBody: {
          confirm_identifier: createBody.name,
        } satisfies DeleteBody,
        example: startRow,
        updateBody: { name: newName, revision: 1 } satisfies ApiBody<
          Entry["updateBodySchema"]
        > &
          ApiBody<ItemEntry["updateBodySchema"]>,
        updatedRecord: { revision: 2 },
      }),
      {
        description: `Move ${one} to another status`,
        fields: schemaRows(machine.TransitionSchema),
        method: "POST",
        path: `/api/admin/${path}/${resource.custom.transition.subpath}`,
        request: json(transitionRequest),
        response: json(
          v.parse(resource.singleSchema, {
            [responseKey]: { ...startRow, ...moved },
          }),
        ),
      },
      ...stockAttachmentDocs(path, one),
    ]);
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
};

const stockLocationDocs = stockDocs(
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

const itemChildEndpoints = <Child extends keyof typeof ITEM_RESOURCE.children>(
  child: Child,
  spec: {
    readonly createBody: v.InferInput<
      (typeof ITEM_RESOURCE.children)[Child]["createBodySchema"]
    >;
    readonly deleteName: string;
    readonly desc: readonly [string, string, string, string];
    readonly listResponse: v.InferInput<
      (typeof ITEM_RESOURCE.custom)[Child]["responseSchema"]
    >;
    readonly responseKey: "accessory" | "listing";
    readonly row: object;
    readonly updateBody: v.InferInput<
      (typeof ITEM_RESOURCE.children)[Child]["updateBodySchema"]
    >;
  },
): EndpointDoc[] => [
  {
    description: spec.desc[0],
    method: "GET",
    path: childDocBase(ITEM_RESOURCE, child),
    response: json(
      v.parse(ITEM_RESOURCE.custom[child].responseSchema, spec.listResponse),
    ),
  },
  ...childWriteDocs([ITEM_RESOURCE, child], {
    createBody: spec.createBody,
    created: { [spec.responseKey]: spec.row },
    deleteBody: { confirm_identifier: spec.deleteName } satisfies DeleteBody,
    desc: [spec.desc[1], spec.desc[2], spec.desc[3]],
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

const LISTING_ROW = {
  listing_id: 3,
  quantity_required: 1,
  stock_item_id: ITEM_EXAMPLE.id,
} satisfies v.InferOutput<typeof StockItemListingRowSchema>;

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

const ITEM_CHILD_ENDPOINTS: EndpointDoc[] = [
  ...itemChildEndpoints("accessories", {
    createBody: {
      accessory_item_id: ACCESSORY_ROW.accessory_item_id,
      packed_inside_parent: ACCESSORY_ROW.packed_inside_parent,
      quantity_required: ACCESSORY_ROW.quantity_required,
      required_in_kit: ACCESSORY_ROW.required_in_kit,
    },
    deleteName: "Tent pegs",
    desc: [
      "List accessories attached to a stock item, its parents, and its kit summary",
      "Attach an accessory to a stock item",
      "Update the options of an attached accessory link",
      "Detach an accessory by confirming its current name",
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
  ...itemChildEndpoints("listings", {
    createBody: {
      listing_id: LISTING_ROW.listing_id,
      quantity_required: LISTING_ROW.quantity_required,
    },
    deleteName: "Weekend camping",
    desc: [
      "List listings linked to a stock item",
      "Link a listing to a stock item",
      "Update the required quantity of a listing link",
      "Detach a listing link by confirming its current name",
    ],
    listResponse: { listings: [LISTING_ROW] },
    responseKey: "listing",
    row: LISTING_ROW,
    updateBody: { quantity_required: 2 },
  }),
];

const stockItemDocs = (view: DocsView): EndpointDoc[] => {
  const base = baseStockItemDocs(view).map((endpoint) =>
    endpoint.method === "GET" && endpoint.path === "/api/admin/stock-items"
      ? {
          ...endpoint,
          description:
            "List stock items with optional filters (location_id, include_sublocations, listing_id, status, item_kind, tracking_mode, kit_state, measured, min_weight_g, max_weight_g, q, attribute_<id>) and calculated summary totals. An invalid or repeated filter answers 400",
          response: json(
            v.parse(ITEM_RESOURCE.listSchema, {
              "stock-items": [
                { ...ITEM_EXAMPLE, revision: 1, status: "available" },
              ],
              summary: EXAMPLE_ITEM_SUMMARY,
            }),
          ),
        }
      : endpoint,
  );
  return [...base, ...shownFor(view)(ITEM_RESOURCE, ITEM_CHILD_ENDPOINTS)];
};

const WAREHOUSE_RESOURCE = ADMIN_API_RESOURCES.warehouse;
const WAREHOUSE_SETTINGS_EXAMPLE = v.parse(WarehouseSettingsResponseSchema, {
  warehouse_settings: { reserved_ready_for_kit: false },
});

const warehouseSettingsDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(WAREHOUSE_RESOURCE, [
    {
      description: "Read warehouse settings",
      method: "GET",
      path: `/api/admin/${WAREHOUSE_RESOURCE.path}/${WAREHOUSE_RESOURCE.custom.settings.subpath}`,
      response: json(WAREHOUSE_SETTINGS_EXAMPLE),
    },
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

/** All warehouse endpoints (stock items, stock locations, and settings). */
export const warehouseDocs = (view: DocsView): EndpointDoc[] => [
  ...stockItemDocs(view),
  ...stockLocationDocs(view),
  ...warehouseSettingsDocs(view),
];

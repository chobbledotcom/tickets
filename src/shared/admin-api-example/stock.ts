/**
 * The doc entries of the stock locations and stock items resources. The
 * paths and the body fields come from the resource table, and the status
 * example derives from each status machine.
 */

import type * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";
import { requireSuccess } from "#shared/result.ts";
import {
  AttachAccessoryBodySchema,
  UpdateAccessoryBodySchema,
} from "#shared/stock/accessories.ts";
import type { StatusPlanner } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  type DocsView,
  type EndpointDoc,
  json,
  recordDocsFor,
  shownFor,
} from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";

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
        request: json({ event, revision: 1 }),
        response: json({
          [resource.label.toLowerCase()]: { ...startRow, ...moved },
        }),
      },
    ]);
  };

type Entry = (typeof ADMIN_API_RESOURCES)["stock-locations"];

const CREATE_BODY = {
  code: "R03",
  kind: "rack",
  max_weight_g: 250000,
  name: "Rack 3",
  parent_path: "WH1/A",
} satisfies ApiBody<Entry["createBodySchema"]>;

/** Example location response: a rack inside zone A of site WH1. */
const EXAMPLE = {
  ...CREATE_BODY,
  id: 7,
  inner_height_mm: null,
  inner_length_mm: null,
  inner_width_mm: null,
  max_volume_cm3: null,
  notes: "",
  parent_id: 4,
  path: "WH1/A/R03",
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

type ItemEntry = (typeof ADMIN_API_RESOURCES)["stock-items"];

const ITEM_CREATE_BODY = {
  listing_id: 3,
  location_id: 7,
  name: "Tent one",
  sku: "TENT-01",
  weight_g: 9000,
} satisfies ApiBody<ItemEntry["createBodySchema"]>;

/** Example stock item response: one tent of listing 3, in location 7. */
const ITEM_EXAMPLE = {
  ...ITEM_CREATE_BODY,
  description: "",
  height_mm: null,
  id: 12,
  item_kind: "primary",
  length_mm: null,
  quantity: 1,
  tracking_mode: "unit",
  width_mm: null,
};

const ACCESSORY_LINK_EXAMPLE = {
  accessory_item_id: 15,
  packed_inside_parent: true,
  parent_item_id: 12,
  quantity_required: 2,
  required_in_kit: true,
};

const baseStockItemDocs = stockDocs(
  "stock-items",
  STOCK_SYSTEM.machines.item,
  "a stock item",
  ITEM_CREATE_BODY,
  ITEM_EXAMPLE,
  "Tent one (repaired)",
  "check_out",
);

const ACCESSORY_ENDPOINTS: EndpointDoc[] = [
  {
    description: "List accessories attached to a stock item, and its parents",
    method: "GET",
    path: "/api/admin/stock-items/:itemId/accessories",
    response: json({ accessories: [ACCESSORY_LINK_EXAMPLE], parents: [] }),
  },
  {
    description: "Attach an accessory to a stock item",
    fields: schemaRows(AttachAccessoryBodySchema),
    method: "POST",
    path: "/api/admin/stock-items/:itemId/accessories",
    request: json({
      accessory_item_id: 15,
      packed_inside_parent: true,
      quantity_required: 2,
      required_in_kit: true,
    }),
    response: json({ accessory: ACCESSORY_LINK_EXAMPLE }),
  },
  {
    description: "Update the options of an attached accessory link",
    fields: schemaRows(UpdateAccessoryBodySchema),
    method: "PUT",
    path: "/api/admin/stock-items/:itemId/accessories/:accessoryId",
    request: json({ packed_inside_parent: false, quantity_required: 1 }),
    response: json({
      accessory: {
        ...ACCESSORY_LINK_EXAMPLE,
        packed_inside_parent: false,
        quantity_required: 1,
      },
    }),
  },
  {
    description: "Detach an accessory from a stock item",
    method: "DELETE",
    path: "/api/admin/stock-items/:itemId/accessories/:accessoryId",
    request: json({}),
    response: json({ status: "ok" }),
  },
];

export const stockItemDocs = (view: DocsView): EndpointDoc[] => [
  ...baseStockItemDocs(view),
  ...shownFor(view)(ADMIN_API_RESOURCES["stock-items"], ACCESSORY_ENDPOINTS),
];

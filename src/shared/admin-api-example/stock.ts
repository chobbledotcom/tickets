/**
 * The doc entries of the stock locations and stock items resources. The
 * paths and the body fields come from the resource table.
 */

import type * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";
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
 *  revision that the caller read. The status example fires `event` on the
 *  example row at revision 1, and the row answers at `status`. */
const stockDocs =
  <Event extends string>(
    path: "stock-items" | "stock-locations",
    one: string,
    createBody: { readonly name: string },
    example: object,
    newName: string,
    schema: v.GenericSchema<unknown, { event: Event; revision: number }>,
    event: Event,
    status: string,
  ) =>
  (view: DocsView): EndpointDoc[] => {
    const resource = ADMIN_API_RESOURCES[path];
    return shownFor(view)(resource, [
      ...recordDocsFor(view.access)(path, one, {
        createBody,
        deleteBody: {
          confirm_identifier: createBody.name,
        } satisfies DeleteBody,
        example,
        updateBody: { name: newName, revision: 1 } satisfies ApiBody<
          Entry["updateBodySchema"]
        > &
          ApiBody<ItemEntry["updateBodySchema"]>,
        updatedRecord: { revision: 2 },
      }),
      {
        description: `Move ${one} to another status`,
        fields: schemaRows(schema),
        method: "POST",
        path: `/api/admin/${path}/${resource.custom.transition.subpath}`,
        request: json({ event, revision: 1 }),
        response: json({
          [resource.label.toLowerCase()]: { ...example, revision: 2, status },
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
  revision: 1,
  status: "active",
};

export const stockLocationDocs = stockDocs(
  "stock-locations",
  "a location",
  CREATE_BODY,
  EXAMPLE,
  "Rack 3 (north)",
  STOCK_LOCATION_MACHINE.TransitionSchema,
  "mark_full",
  "full",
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
  revision: 1,
  status: "available",
  tracking_mode: "unit",
  width_mm: null,
};

export const stockItemDocs = stockDocs(
  "stock-items",
  "a stock item",
  ITEM_CREATE_BODY,
  ITEM_EXAMPLE,
  "Tent one (repaired)",
  STOCK_ITEM_MACHINE.TransitionSchema,
  "check_out",
  "checked_out",
);

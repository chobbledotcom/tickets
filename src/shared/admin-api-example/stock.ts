/**
 * The doc entries of the stock locations and stock items resources. The
 * paths and the body fields come from the resource table.
 */

import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";
import { StockLocationTransitionSchema } from "#shared/stock/commands.ts";
import {
  type DocsView,
  type EndpointDoc,
  json,
  recordDocsFor,
  shownFor,
} from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";

/** The record routes of one stock resource. The delete names the example
 *  row, and the update sends the revision that the caller read. */
const stockRecordDocs = (
  view: DocsView,
  path: "stock-items" | "stock-locations",
  one: string,
  createBody: { readonly name: string },
  example: object,
  newName: string,
): EndpointDoc[] =>
  recordDocsFor(view.access)(path, one, {
    createBody,
    deleteBody: { confirm_identifier: createBody.name } satisfies DeleteBody,
    example,
    updateBody: { name: newName, revision: 1 } satisfies ApiBody<
      Entry["updateBodySchema"]
    > &
      ApiBody<ItemEntry["updateBodySchema"]>,
    updatedRecord: { revision: 2 },
  });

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

/** The documented stock location routes, while the warehouse feature is
 *  on. An update sends the revision that the caller read. */
export const stockLocationDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(ADMIN_API_RESOURCES["stock-locations"], [
    ...stockRecordDocs(
      view,
      "stock-locations",
      "a location",
      CREATE_BODY,
      EXAMPLE,
      "Rack 3 (north)",
    ),
    {
      description: "Move a location to another status",
      fields: schemaRows(StockLocationTransitionSchema),
      method: "POST",
      path: `/api/admin/stock-locations/${ADMIN_API_RESOURCES["stock-locations"].custom.transition.subpath}`,
      request: json({
        event: "mark_full",
        revision: 1,
      } satisfies ApiBody<typeof StockLocationTransitionSchema>),
      response: json({
        location: { ...EXAMPLE, revision: 2, status: "full" },
      }),
    },
  ]);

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
  tracking_mode: "unit",
  width_mm: null,
};

/** The documented stock item routes, while the warehouse feature is on. An
 *  update sends the revision that the caller read. */
export const stockItemDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(
    ADMIN_API_RESOURCES["stock-items"],
    stockRecordDocs(
      view,
      "stock-items",
      "a stock item",
      ITEM_CREATE_BODY,
      ITEM_EXAMPLE,
      "Tent one (repaired)",
    ),
  );

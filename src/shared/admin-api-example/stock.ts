/**
 * The doc entries of the stock locations resource. The paths and the body
 * fields come from the resource table.
 */

import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { StockLocationTransitionBodySchema } from "#shared/admin-api-stock.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";
import {
  type DocsView,
  type EndpointDoc,
  json,
  recordDocsFor,
  shownFor,
} from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";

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
    ...recordDocsFor(view.access)("stock-locations", "a location", {
      createBody: CREATE_BODY,
      deleteBody: { confirm_identifier: "Rack 3" } satisfies DeleteBody,
      example: EXAMPLE,
      updateBody: {
        name: "Rack 3 (north)",
        revision: 1,
      } satisfies ApiBody<Entry["updateBodySchema"]>,
    }),
    {
      description: "Move a location to another status",
      fields: schemaRows(StockLocationTransitionBodySchema),
      method: "POST",
      path: `/api/admin/stock-locations/${ADMIN_API_RESOURCES["stock-locations"].custom.transition.subpath}`,
      request: json({
        event: "mark_full",
        revision: 1,
      } satisfies ApiBody<typeof StockLocationTransitionBodySchema>),
      response: json({
        location: { ...EXAMPLE, revision: 2, status: "full" },
      }),
    },
  ]);

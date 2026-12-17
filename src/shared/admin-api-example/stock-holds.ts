import * as v from "valibot";
import { stockHoldApi } from "#shared/admin-api-stock-holds.ts";
import {
  customRouteDoc,
  type DocsView,
  type EndpointDoc,
  json,
  shownFor,
} from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";
import { WAREHOUSE_DOC_FIXTURES } from "./stock.ts";

const hold = {
  allocation_id: null,
  first_day: "2026-06-12",
  held_for: "Alice",
  id: 7,
  last_day: "2026-06-14",
  outcome: "open",
  quantity: 1,
  revision: 1,
  stock_item_id: WAREHOUSE_DOC_FIXTURES.item.id,
} as const;

const body = {
  held_for: hold.held_for,
  idempotency_key: "hold-tent-alice-01",
  last_day: hold.last_day,
  quantity: hold.quantity,
  revision: 2,
  stock_item_id: hold.stock_item_id,
} satisfies v.InferInput<typeof stockHoldApi.createBodySchema>;

export const stockHoldDocs = (view: DocsView): EndpointDoc[] =>
  shownFor(view)(stockHoldApi, [
    {
      description:
        "Hold stock from today through last_day in the site calendar. Supply the item revision. Use quantity 1 for a single item. A new hold returns 201. An exact retry returns 200 with the current outcome and original dates. An open hold stops after last_day. A different request with the same key returns 409.",
      fields: schemaRows(stockHoldApi.createBodySchema),
      method: "POST",
      path: `/api/admin/${stockHoldApi.path}`,
      request: json(v.parse(stockHoldApi.createBodySchema, body)),
      response: json(
        v.parse(stockHoldApi.createResponseSchema, { hold, replayed: false }),
      ),
    },
    customRouteDoc(stockHoldApi.path)(
      stockHoldApi.custom.release,
      "Release a live hold. Supply the hold revision, not the item revision. This frees only the quantity on this hold.",
      { hold: { ...hold, outcome: "released", revision: 2 } },
      { revision: hold.revision, stock_item_id: hold.stock_item_id },
    ),
  ]);

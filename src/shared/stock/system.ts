// effects: pure
/** The one declaration of warehouse stock. The schema, the codecs, the
 *  record, the forms, the JSON API, and the state map on `/admin/schema` all
 *  read their words and rules from here. */

import {
  STOCK_ITEM_FIELDS,
  STOCK_LOCATION_FIELDS,
} from "#shared/stock/fields.ts";
import {
  STOCK_LOCATION_EVENTS,
  STOCK_LOCATION_MOVES,
  STOCK_LOCATION_NODES,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  STOCK_LOCATION_KINDS,
  STOCK_LOCATION_RANK,
} from "#shared/stock/primitives.ts";

export const STOCK_SYSTEM = {
  /** The admin feature that shows the warehouse. */
  feature: "warehouse",
  fields: { item: STOCK_ITEM_FIELDS, location: STOCK_LOCATION_FIELDS },
  locationKinds: STOCK_LOCATION_KINDS,
  locationRank: STOCK_LOCATION_RANK,
  machines: {
    location: {
      events: STOCK_LOCATION_EVENTS,
      moves: STOCK_LOCATION_MOVES,
      nodes: STOCK_LOCATION_NODES,
      statuses: StockLocationStatusSchema.options,
    },
  },
} as const;

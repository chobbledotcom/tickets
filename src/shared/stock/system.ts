// effects: pure
/** The one declaration of warehouse stock. The schema, the codecs, the
 *  record, the forms, the JSON API, and the state map on `/admin/schema` all
 *  read their words and rules from here. */

import {
  STOCK_ITEM_FIELDS,
  STOCK_LOCATION_FIELDS,
  STOCK_POOL_FIELDS,
} from "#shared/stock/fields.ts";
import {
  STOCK_ALLOCATION_MACHINE,
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";
import {
  STOCK_LOCATION_KINDS,
  STOCK_LOCATION_RANK,
} from "#shared/stock/primitives.ts";
import { STOCK_TARGETS } from "#shared/stock/targets.ts";

export const STOCK_SYSTEM = {
  /** The admin feature that shows the warehouse. */
  feature: "warehouse",
  fields: {
    item: STOCK_ITEM_FIELDS,
    location: STOCK_LOCATION_FIELDS,
    pool: STOCK_POOL_FIELDS,
  },
  locationKinds: STOCK_LOCATION_KINDS,
  locationRank: STOCK_LOCATION_RANK,
  machines: {
    allocation: STOCK_ALLOCATION_MACHINE,
    item: STOCK_ITEM_MACHINE,
    location: STOCK_LOCATION_MACHINE,
  },
  targets: STOCK_TARGETS,
} as const;

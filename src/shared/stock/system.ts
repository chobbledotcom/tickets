// effects: pure
/** The one declaration of warehouse stock. The record, the forms, and the
 *  JSON API read their words and rules from here. */

import { STOCK_LOCATION_FIELDS } from "#shared/stock/fields.ts";
import {
  STOCK_LOCATION_KINDS,
  STOCK_LOCATION_RANK,
} from "#shared/stock/primitives.ts";

export const STOCK_SYSTEM = {
  /** The admin feature that shows the warehouse. */
  feature: "warehouse",
  fields: { location: STOCK_LOCATION_FIELDS },
  locationKinds: STOCK_LOCATION_KINDS,
  locationRank: STOCK_LOCATION_RANK,
} as const;

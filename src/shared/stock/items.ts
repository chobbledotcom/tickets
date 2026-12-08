// effects: pure
/** The rules of a stock item. A save must satisfy them before it writes.
 *  The module also holds the one table of the reasons that a save writes
 *  nothing. */

import * as v from "valibot";
import {
  type StockLocationState,
  stockLocationAcceptsPutaway,
} from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_DEFAULTS,
  type StockItemKind,
  StockItemKindSchema,
  type TrackingMode,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";

/** Why the rules refuse a save. */
export type StockItemRuleFailure =
  | "listing_missing"
  | "listing_required"
  | "location_closed"
  | "location_missing"
  | "quantity_unit";

/** Why a save writes nothing. */
export type StockItemFailure =
  | StockItemRuleFailure
  | "notFound"
  | "sku_taken"
  | "stale";

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a save writes nothing. A wrong input
 *  is 400. A row or a location in a state that refuses the save is 409. A
 *  new reason is a type error until it has a status here. */
export const STOCK_ITEM_FAILURE_STATUS = {
  listing_missing: 400,
  listing_required: 400,
  location_closed: 409,
  location_missing: 400,
  notFound: 404,
  quantity_unit: 400,
  sku_taken: 400,
  stale: 409,
} as const satisfies Record<StockItemFailure, number>;
/* jscpd:ignore-end */

/** The facts that the rules read. The write reads them from the database
 *  inside its transaction. `listing` is null when the save names no
 *  listing, and `location` is null when no location has the id.
 *  `storedLocationId` is the location of the row before the save, or null
 *  for a new item. */
export type StockItemFacts = {
  readonly itemKind: StockItemKind;
  readonly listing: "found" | "missing" | null;
  readonly location: (StockLocationState & { readonly id: number }) | null;
  readonly quantity: number;
  readonly storedLocationId: number | null;
  readonly trackingMode: TrackingMode;
};

/** Why the location refuses the item, or null. An item that stays where it
 *  is passes, whatever the status of its location. */
const locationRefusalOrNull = ({
  location,
  storedLocationId,
}: StockItemFacts): StockItemRuleFailure | null => {
  if (location === null) return "location_missing";
  return location.id === storedLocationId ||
    stockLocationAcceptsPutaway(location)
    ? null
    : "location_closed";
};

/** Why the listing link is wrong, or null. A main item needs a listing. An
 *  accessory can go without one. */
const listingRefusalOrNull = ({
  itemKind,
  listing,
}: StockItemFacts): StockItemRuleFailure | null => {
  if (listing === "missing") return "listing_missing";
  return listing === null && itemKind === "primary" ? "listing_required" : null;
};

/** Why the rules refuse a save, or null when the save can write. A row that
 *  is one unit has a quantity of 1. */
export const stockItemRefusalOrNull = (
  facts: StockItemFacts,
): StockItemRuleFailure | null => {
  if (facts.trackingMode === "unit" && facts.quantity !== 1) {
    return "quantity_unit";
  }
  return listingRefusalOrNull(facts) ?? locationRefusalOrNull(facts);
};

/** The values of a save that have a default. A JSON create can leave each
 *  one out. */
export type StockItemDefaulted = {
  readonly itemKind?: string | undefined;
  readonly listingId?: number | null | undefined;
  readonly quantity?: number | undefined;
  readonly trackingMode?: string | undefined;
};

/** The values of a save, with the default in place of each value that the
 *  write left out. A save that names no listing has none. */
export const stockItemValues = (input: StockItemDefaulted) => ({
  itemKind: v.parse(
    StockItemKindSchema,
    input.itemKind ?? STOCK_ITEM_DEFAULTS.itemKind,
  ),
  listingId: input.listingId ?? null,
  quantity: input.quantity ?? STOCK_ITEM_DEFAULTS.quantity,
  trackingMode: v.parse(
    TrackingModeSchema,
    input.trackingMode ?? STOCK_ITEM_DEFAULTS.trackingMode,
  ),
});

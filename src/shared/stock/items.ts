// effects: pure
/** The rules of a stock item. A save must satisfy them before it writes.
 *  The module also holds the one table of the reasons that a command writes
 *  nothing. */

import * as v from "valibot";
import {
  type STOCK_ITEM_MACHINE,
  type StockLocationState,
  stockLocationAcceptsPutaway,
} from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_DEFAULTS,
  StockItemKindSchema,
  type TrackingMode,
  TrackingModeSchema,
  UNIT_QUANTITY,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";

/** Why the rules refuse a save. */
export type StockItemRuleFailure =
  | "listing_missing"
  | "location_closed"
  | "location_missing"
  | "quantity_unit";

/** Why a save writes nothing. */
export type StockItemSaveFailure =
  | StockItemRuleFailure
  | "notFound"
  | "sku_taken"
  | "stale";

/** The body of a status command of an item. */
export type StockItemTransition = v.InferOutput<
  typeof STOCK_ITEM_MACHINE.TransitionSchema
>;

/** Why a status command writes nothing. */
export type StockItemTransitionFailure = "notFound" | "refused" | "stale";

/** Why a delete writes nothing. */
export type StockItemDeleteFailure = "notFound" | "not_retired";

export type StockItemFailure =
  | StockItemSaveFailure
  | StockItemTransitionFailure
  | StockItemDeleteFailure;

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a command writes nothing. A wrong
 *  input is 400. A row or a location in a state that refuses the command is
 *  409. A new reason is a type error until it has a status here. */
export const STOCK_ITEM_FAILURE_STATUS = {
  listing_missing: 400,
  location_closed: 409,
  location_missing: 400,
  not_retired: 409,
  notFound: 404,
  quantity_unit: 400,
  refused: 409,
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

/** Why the rules refuse a save, or null when the save can write. A row that
 *  is one unit has a quantity of 1. */
export const stockItemRefusalOrNull = (
  facts: StockItemFacts,
): StockItemRuleFailure | null => {
  if (
    facts.trackingMode === UNIT_TRACKING_MODE &&
    facts.quantity !== UNIT_QUANTITY
  ) {
    return "quantity_unit";
  }
  if (facts.listing === "missing") return "listing_missing";
  return locationRefusalOrNull(facts);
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

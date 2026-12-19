// effects: pure
/** The rules of a stock item. A save must satisfy them before it writes.
 *  The module also holds the one table of the reasons that a command writes
 *  nothing. */

import * as v from "valibot";
import { onHandQuantityOf } from "#shared/stock/calculators.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
  type StockAllocationStatus,
  type StockItemEvent,
  type StockItemStatus,
  type StockLocationState,
  stockLocationAcceptsPutaway,
} from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_DEFAULTS,
  StockItemKindSchema,
  type StockMovementKind,
  type TrackingMode,
  TrackingModeSchema,
  UNIT_QUANTITY,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import {
  SHARED_STOCK_FAILURE_STATUS,
  type StatusDeleteFailure,
  type StatusState,
  type StatusTransitionFailure,
} from "#shared/stock/status-machine.ts";

/** Why the rules refuse a save. */
export type StockItemRuleFailure =
  | "accessory_quantity_unit"
  | "has_active_allocations"
  | "listing_quantity_unit"
  | "location_closed"
  | "location_missing"
  | "not_movable"
  | "pool_missing"
  | "quantity_below_allocated"
  | "quantity_unit";

/** Why a save writes nothing. */
export type StockItemSaveFailure =
  | StockItemRuleFailure
  | "has_hold"
  | "notFound"
  | "sku_taken"
  | "stale";

/** Why a status command writes nothing. */
export type StockItemTransitionFailure =
  | StatusTransitionFailure
  | "has_active_allocations"
  | "has_hold"
  | "has_kit_links"
  | "has_listing_links"
  | "idempotency_conflict";

/** The body of a status command of an item. */
export type StockItemTransition = v.InferOutput<
  typeof STOCK_ITEM_MACHINE.TransitionSchema
> & {
  readonly idempotencyKey?: string | undefined;
};

export type StockItemFailure =
  | StockItemSaveFailure
  | StockItemTransitionFailure
  | StatusDeleteFailure;

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a command writes nothing. A wrong
 *  input is 400. A row or a location in a state that refuses the command is
 *  409. A new reason is a type error until it has a status here. */
export const STOCK_ITEM_FAILURE_STATUS = {
  ...SHARED_STOCK_FAILURE_STATUS,
  accessory_quantity_unit: 400,
  has_active_allocations: 409,
  has_hold: 409,
  has_kit_links: 409,
  has_listing_links: 409,
  idempotency_conflict: 409,
  listing_quantity_unit: 400,
  location_closed: 409,
  location_missing: 400,
  not_movable: 409,
  pool_missing: 400,
  quantity_below_allocated: 409,
  quantity_unit: 400,
  sku_taken: 400,
} as const satisfies Record<StockItemFailure, number>;
/* jscpd:ignore-end */

/** The facts that the rules read. The write reads them from the database
 *  inside its transaction. `location` is null when no location has the id.
 *  `storedLocationId` is the location of the row before the save, or null
 *  for a new item. `status` is the status of the row before the save. A new
 *  item has the start status. */
export type StockItemFacts = {
  readonly activeAllocationCount?: number | undefined;
  readonly checkedOutQuantity?: number | undefined;
  readonly hasMultiUnitAccessoryLink: boolean;
  readonly hasMultiUnitListingLink: boolean;
  readonly location: (StockLocationState & { readonly id: number }) | null;
  readonly peakAllocatedQuantity?: number | undefined;
  readonly poolMissing: boolean;
  readonly quantity: number;
  readonly status: StockItemStatus;
  readonly storedLocationId: number | null;
  readonly storedQuantity?: number | null | undefined;
  readonly storedTrackingMode?: TrackingMode | null | undefined;
  readonly trackingMode: TrackingMode;
};

export const itemIsMovable = STOCK_ITEM_MACHINE.where((node) => node.movable);

export const canMoveStock = (
  item: {
    status: StockItemStatus;
    trackingMode: TrackingMode;
    quantity: number;
  },
  checkedOut: number,
): boolean => onHandQuantityOf(item, checkedOut) > 0;

const itemIsOutOfUse = STOCK_ITEM_MACHINE.where((node) => node.outOfUse);
const locationHoldsOutOfUse = STOCK_LOCATION_MACHINE.where(
  (node) => node.holdsOutOfUse,
);

/** Whether a location takes an item that arrives. An item that is out of
 *  use can also go into a location in quarantine. */
export const locationTakes = (
  location: StockLocationState,
  status: StockItemStatus,
): boolean =>
  itemIsOutOfUse({ status })
    ? locationHoldsOutOfUse(location)
    : stockLocationAcceptsPutaway(location);

/** Why the location refuses the item, or null. An item that stays where it
 *  is passes, whatever its status and the status of its location. Only an
 *  item in the warehouse can move. */
const locationRefusalOrNull = (
  facts: StockItemFacts,
): StockItemRuleFailure | null => {
  const { location, status, storedLocationId } = facts;
  if (location === null) return "location_missing";
  if (location.id === storedLocationId) return null;
  if (
    storedLocationId !== null &&
    !canMoveStock(
      {
        quantity: facts.storedQuantity ?? facts.quantity,
        status,
        trackingMode: facts.storedTrackingMode ?? facts.trackingMode,
      },
      facts.checkedOutQuantity ?? 0,
    )
  ) {
    return "not_movable";
  }
  return locationTakes(location, status) ? null : "location_closed";
};

const trackingModeRefusalOrNull = (
  facts: StockItemFacts,
): StockItemRuleFailure | null => {
  if (
    (facts.storedTrackingMode ?? facts.trackingMode) !== facts.trackingMode &&
    (facts.activeAllocationCount ?? 0) > 0
  ) {
    return "has_active_allocations";
  }
  if (facts.trackingMode !== UNIT_TRACKING_MODE) return null;
  if (facts.quantity !== UNIT_QUANTITY) return "quantity_unit";
  if (facts.hasMultiUnitAccessoryLink) return "accessory_quantity_unit";
  return facts.hasMultiUnitListingLink ? "listing_quantity_unit" : null;
};

/** Why the rules refuse a save, or null when the save can write. A row that
 *  is one unit has a quantity of 1. */
export const stockItemRefusalOrNull = (
  facts: StockItemFacts,
): StockItemRuleFailure | null => {
  if (facts.poolMissing) return "pool_missing";
  const modeRefusal = trackingModeRefusalOrNull(facts);
  if (modeRefusal !== null) return modeRefusal;
  if (
    facts.quantity < (facts.peakAllocatedQuantity ?? 0) &&
    facts.quantity < (facts.storedQuantity ?? Number.POSITIVE_INFINITY)
  ) {
    return "quantity_below_allocated";
  }
  return locationRefusalOrNull(facts);
};

type ItemHold = "checked_out" | "reserved" | "none";

/** A checkout takes priority over a reservation for another date. */
export const itemAllocationHold = (
  rows: readonly StatusState<StockAllocationStatus>[],
  holds: readonly unknown[] = [],
): ItemHold =>
  rows.some((row) => row.status === "checked_out")
    ? "checked_out"
    : holds.length > 0 || rows.some((row) => row.status === "reserved")
      ? "reserved"
      : "none";

const RESERVED_ONLY_PERMITTED_EVENTS: readonly StockItemEvent[] = [
  "start_maintenance",
  "finish_maintenance",
  "report_damaged",
  "report_missing",
];

/** A reservation permits repairs and checking in a missing or out unit. */
export const itemTransitionBlockedByAllocations = (
  status: StockItemStatus,
  hold: ItemHold,
  event: StockItemEvent,
): boolean => {
  if (hold !== "reserved") return hold === "checked_out";
  if (RESERVED_ONLY_PERMITTED_EVENTS.includes(event)) return false;
  return !(
    event === "check_in" &&
    (status === "missing" || status === "checked_out")
  );
};

/** The manual events in button order. */
export const allowedItemEventsWithAllocations = (
  status: StockItemStatus,
  hold: ItemHold,
): StockItemEvent[] => {
  if (hold === "checked_out") return [];
  const events = STOCK_ITEM_MACHINE.eventsFrom(status);
  return hold === "none"
    ? events
    : events.filter(
        (event) => !itemTransitionBlockedByAllocations(status, hold, event),
      );
};

/** The values of a save that have a default. A JSON create can leave each
 *  one out. */
export type StockItemDefaulted = {
  readonly itemKind?: string | undefined;
  readonly poolId?: number | null | undefined;
  readonly quantity?: number | undefined;
  readonly trackingMode?: string | undefined;
};

/** The values of a save, with the default in place of each value that the
 *  write left out. */
export const stockItemValues = (input: StockItemDefaulted) => ({
  itemKind: v.parse(
    StockItemKindSchema,
    input.itemKind ?? STOCK_ITEM_DEFAULTS.itemKind,
  ),
  poolId: input.poolId ?? null,
  quantity: input.quantity ?? STOCK_ITEM_DEFAULTS.quantity,
  trackingMode: v.parse(
    TrackingModeSchema,
    input.trackingMode ?? STOCK_ITEM_DEFAULTS.trackingMode,
  ),
});

/** A location as a row of history names it. `none` means that the row holds
 *  no location. `deleted` means that the location is gone. */
export type MovementPlace = "deleted" | "none" | { readonly path: string };

/** The place of one location of a row of history. `path` is null when no
 *  location has the id. */
export const movementPlace = (
  locationId: number | null,
  path: string | null,
): MovementPlace => {
  if (locationId === null) return "none";
  return path === null ? "deleted" : { path };
};

/** What a row of history records beside its item and the status after the
 *  write. */
export type SavedMovement = {
  readonly fromLocationId: number | null;
  readonly fromStatus: StockItemStatus | null;
  readonly idempotencyKey?: string | null | undefined;
  readonly kind: StockMovementKind;
  readonly toLocationId: number | null;
};

/** The row of history of one status change. It holds no location. */
export const statusChangeOf = (
  stored: { readonly status: StockItemStatus },
  idempotencyKey?: string | null,
): SavedMovement => ({
  fromLocationId: null,
  fromStatus: stored.status,
  idempotencyKey: idempotencyKey ?? null,
  kind: "status_change",
  toLocationId: null,
});

/** The row of history of one save. `stored` is the row before the save, or
 *  undefined for a new item. Null when the save kept the item where it was:
 *  such a save adds no row. */
export const savedMovementOrNull = (
  stored:
    | { readonly locationId: number; readonly status: StockItemStatus }
    | undefined,
  saved: { readonly locationId: number },
): SavedMovement | null => {
  if (stored === undefined) {
    return {
      fromLocationId: null,
      fromStatus: null,
      kind: "receive",
      toLocationId: saved.locationId,
    };
  }
  return stored.locationId === saved.locationId
    ? null
    : {
        fromLocationId: stored.locationId,
        fromStatus: stored.status,
        kind: "move",
        toLocationId: saved.locationId,
      };
};

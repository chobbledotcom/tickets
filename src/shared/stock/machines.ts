// effects: pure
/** Each stock machine declares its statuses and events. A missing move
 *  means that the machine refuses the event in that status. */

import * as v from "valibot";
import {
  type StatusState,
  statusMachine,
} from "#shared/stock/status-machine.ts";

/* jscpd:ignore-start -- static data, not code */
/** The machine of a stock location. `retired` takes no event: a retired
 *  location is deleted, not opened again. `acceptsPutaway` says that new
 *  stock can go in. `holdsOutOfUse` says that stock that is out of use can
 *  go in. `requiresEmpty` says that a location must hold nothing
 *  before it enters the status. `deletable` says that an operator can delete
 *  the location. */
export const STOCK_LOCATION_MACHINE = statusMachine({
  atlasId: "stock_locations",
  eventIds: [
    "mark_full",
    "reopen",
    "quarantine",
    "start_maintenance",
    "retire",
  ],
  facts: {
    acceptsPutaway: false,
    deletable: false,
    holdsOutOfUse: false,
    requiresEmpty: false,
  },
  moves: {
    active: {
      mark_full: "full",
      quarantine: "quarantine",
      retire: "retired",
      start_maintenance: "maintenance",
    },
    full: {
      quarantine: "quarantine",
      reopen: "active",
      start_maintenance: "maintenance",
    },
    maintenance: {
      quarantine: "quarantine",
      reopen: "active",
      retire: "retired",
    },
    quarantine: {
      reopen: "active",
      retire: "retired",
      start_maintenance: "maintenance",
    },
    retired: {},
  },
  start: "active",
  statusFacts: {
    active: { acceptsPutaway: true, holdsOutOfUse: true },
    quarantine: { holdsOutOfUse: true },
    retired: { deletable: true, requiresEmpty: true },
  },
  statusIds: ["active", "full", "quarantine", "maintenance", "retired"],
  what: "stock location",
});

const MOVES_BLOCKED_BY_HOLD = {
  check_out: "checked_out",
  dispatch_transfer: "in_transit",
  retire: "retired",
} as const;

const HELD_ITEM_MOVES = {
  report_damaged: "damaged",
  report_missing: "missing",
  start_maintenance: "maintenance",
} as const;

/** The machine of a stock item. `retired` takes no event: a retired item is
 *  deleted, not used again. `deletable` says that an operator can delete the
 *  item. `movable` says that the item is in the warehouse, so an operator
 *  can move it to another location. `outOfUse` says that nobody can use the
 *  item until its repair ends. */
export const STOCK_ITEM_MACHINE = statusMachine({
  atlasId: "stock_items",
  eventIds: [
    "check_out",
    "check_in",
    "dispatch_transfer",
    "arrive",
    "start_maintenance",
    "finish_maintenance",
    "report_damaged",
    "report_missing",
    "retire",
  ],
  facts: {
    deletable: false,
    kitReady: false,
    kitReadyWhenReserved: false,
    movable: false,
    outOfUse: false,
  },
  moves: {
    available: { ...HELD_ITEM_MOVES, ...MOVES_BLOCKED_BY_HOLD },
    checked_out: {
      check_in: "available",
      report_damaged: "damaged",
      report_missing: "missing",
      start_maintenance: "maintenance",
    },
    damaged: { retire: "retired", start_maintenance: "maintenance" },
    in_transit: {
      arrive: "available",
      report_damaged: "damaged",
      report_missing: "missing",
    },
    maintenance: {
      finish_maintenance: "available",
      report_damaged: "damaged",
      report_missing: "missing",
      retire: "retired",
    },
    missing: { check_in: "available", retire: "retired" },
    reserved: HELD_ITEM_MOVES,
    retired: {},
  },
  start: "available",
  statusFacts: {
    available: { kitReady: true, movable: true },
    damaged: { movable: true, outOfUse: true },
    maintenance: { movable: true, outOfUse: true },
    reserved: { kitReadyWhenReserved: true, movable: true },
    retired: { deletable: true },
  },
  statusIds: [
    "available",
    "reserved",
    "checked_out",
    "in_transit",
    "maintenance",
    "damaged",
    "missing",
    "retired",
  ],
  what: "stock item",
});

/** Only cancelled, returned or lost reservations can leave with the item or booking. */
export const STOCK_ALLOCATION_MACHINE = statusMachine({
  atlasId: "stock_allocations",
  eventIds: ["check_out", "return", "mark_lost", "cancel"],
  facts: { deletable: false },
  moves: {
    cancelled: {},
    checked_out: { mark_lost: "lost", return: "returned" },
    lost: {},
    reserved: { cancel: "cancelled", check_out: "checked_out" },
    returned: {},
  },
  start: "reserved",
  statusFacts: {
    cancelled: { deletable: true },
    lost: { deletable: true },
    returned: { deletable: true },
  },
  statusIds: ["reserved", "checked_out", "returned", "cancelled", "lost"],
  what: "stock allocation",
});
/* jscpd:ignore-end */

type StockEvent<Machine extends { EventSchema: v.GenericSchema }> =
  v.InferOutput<Machine["EventSchema"]>;

export const StockAllocationStatusSchema =
  STOCK_ALLOCATION_MACHINE.StatusSchema;

export const ACTIVE_ALLOCATION_STATUSES =
  STOCK_ALLOCATION_MACHINE.statusesWhere((node) => !node.deletable);

export const ActiveAllocationStatusSchema = v.picklist(
  ACTIVE_ALLOCATION_STATUSES,
);
export type ActiveAllocationStatus = v.InferOutput<
  typeof ActiveAllocationStatusSchema
>;

export const StockLocationStatusSchema = STOCK_LOCATION_MACHINE.StatusSchema;
export type StockLocationStatus = v.InferOutput<
  typeof StockLocationStatusSchema
>;
export type StockLocationEvent = StockEvent<typeof STOCK_LOCATION_MACHINE>;
/** The stored column that decides which node a location sits on. */
export type StockLocationState = StatusState<StockLocationStatus>;

/** Whether new stock can go into a location in this state. */
export const stockLocationAcceptsPutaway = STOCK_LOCATION_MACHINE.where(
  (node) => node.acceptsPutaway,
);

/** The statuses that a location enters only while it holds nothing. A
 *  location in such a status also takes no new location. */
export const STOCK_LOCATION_EMPTY_STATUSES =
  STOCK_LOCATION_MACHINE.statusesWhere((node) => node.requiresEmpty);

export const StockItemStatusSchema = STOCK_ITEM_MACHINE.StatusSchema;
export type StockItemStatus = v.InferOutput<typeof StockItemStatusSchema>;
export type StockItemEvent = StockEvent<typeof STOCK_ITEM_MACHINE>;

export const itemEventBlockedByHold = (event: StockItemEvent): boolean =>
  Object.hasOwn(MOVES_BLOCKED_BY_HOLD, event);

export type ItemStock = {
  readonly status: StockItemStatus;
  readonly quantity: number;
};

export const allowedItemEvents = (
  item: ItemStock,
  onHand: number,
  held: boolean,
): readonly StockItemEvent[] => {
  const { status } = item;
  if (held && (status === "checked_out" || hasBatchLoan(item, onHand)))
    return [];
  const events = STOCK_ITEM_MACHINE.eventsFrom(status);
  return held
    ? events.filter((event) => !itemEventBlockedByHold(event))
    : events;
};

const STAFF_ONLY_ITEM_EVENTS: readonly StockItemEvent[] = ["retire"];

/** Whether this role can send the event. Only staff send some events. */
export const canSendItemEvent = (
  isStaff: boolean,
  event: StockItemEvent,
): boolean => isStaff || !STAFF_ONLY_ITEM_EVENTS.includes(event);

/** The statuses in which a stock item occupies its warehouse location. */
export const STOCK_ITEM_ON_HAND_STATUSES = STOCK_ITEM_MACHINE.statusesWhere(
  (node) => node.movable,
);

/** Whether a stock item physically occupies its warehouse location. */
export const isStockItemOnHand = STOCK_ITEM_MACHINE.where(
  (node) => node.movable,
);

/** A batch keeps its status while the order has some or all of its stock. */
export const hasBatchLoan = (item: ItemStock, onHand: number) =>
  isStockItemOnHand(item) && item.quantity > onHand;

const stockItemAlwaysKitReady = STOCK_ITEM_MACHINE.where(
  (node) => node.kitReady,
);

/** Whether a stock item has the status that the warehouse setting can count
 *  as ready in a kit. */
export const isStockItemReserved = STOCK_ITEM_MACHINE.where(
  (node) => node.kitReadyWhenReserved,
);

/** Whether a stock item status counts as ready in a kit under the site's
 *  warehouse setting. */
export const isStockItemReadyForKit = (
  state: StatusState<StockItemStatus>,
  reservedCountsAsReady: boolean,
): boolean =>
  stockItemAlwaysKitReady(state) ||
  (reservedCountsAsReady && isStockItemReserved(state));

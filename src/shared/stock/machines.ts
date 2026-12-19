// effects: pure
/** The machines of a stock location and of a stock item. Each one holds the
 *  words of the `status` column, the start status, the events that an
 *  operator fires, and where each event moves each status. A cell that a
 *  table leaves out is a declared refusal. */

import type * as v from "valibot";
import { isOneOf } from "#fp";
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
    available: {
      check_out: "checked_out",
      dispatch_transfer: "in_transit",
      report_damaged: "damaged",
      report_missing: "missing",
      retire: "retired",
      start_maintenance: "maintenance",
    },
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
    reserved: {
      check_out: "checked_out",
      dispatch_transfer: "in_transit",
      report_damaged: "damaged",
      report_missing: "missing",
    },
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
/* jscpd:ignore-end */

export const StockLocationStatusSchema = STOCK_LOCATION_MACHINE.StatusSchema;
export type StockLocationStatus = v.InferOutput<
  typeof StockLocationStatusSchema
>;
export type StockLocationEvent = v.InferOutput<
  typeof STOCK_LOCATION_MACHINE.EventSchema
>;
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
export type StockItemEvent = v.InferOutput<
  typeof STOCK_ITEM_MACHINE.EventSchema
>;

const BLOCKED_WHILE_HELD: readonly StockItemEvent[] = [
  "check_out",
  "dispatch_transfer",
  "retire",
];

export const itemEventBlockedByHold = isOneOf(BLOCKED_WHILE_HELD);

export const allowedItemEvents = (
  status: StockItemStatus,
  held: boolean,
): readonly StockItemEvent[] => {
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

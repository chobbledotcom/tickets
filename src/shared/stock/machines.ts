// effects: pure
/** The machines of a stock location and of a stock item. Each one holds the
 *  words of the `status` column, the start status, the events that an
 *  operator fires, and where each event moves each status. A cell that a
 *  table leaves out is a declared refusal. */

import * as v from "valibot";
import {
  type TrackingMode,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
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
    "reserve",
    "release",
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
    usable: false,
  },
  moves: {
    available: {
      check_out: "checked_out",
      dispatch_transfer: "in_transit",
      report_damaged: "damaged",
      report_missing: "missing",
      reserve: "reserved",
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
      release: "available",
      report_damaged: "damaged",
      report_missing: "missing",
      start_maintenance: "maintenance",
    },
    retired: {},
  },
  start: "available",
  statusFacts: {
    available: { kitReady: true, movable: true, usable: true },
    checked_out: { usable: true },
    damaged: { movable: true, outOfUse: true },
    in_transit: {},
    maintenance: { movable: true, outOfUse: true },
    missing: {},
    reserved: { kitReadyWhenReserved: true, movable: true, usable: true },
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

const stockItemStatusUsable = STOCK_ITEM_MACHINE.where((node) => node.usable);

/** Status and tracking mode pair that governs whether stock counts as usable. */
export type StockItemAvailability = {
  readonly status: StockItemStatus;
  readonly trackingMode: TrackingMode;
};

/** Whether a stock item counts as usable supply for orders. Single units are
 *  usable in `available`, `reserved`, or `checked_out`. Batch items are usable
 *  in `available` only. */
export const isStockItemUsable = (item: StockItemAvailability): boolean =>
  item.trackingMode === UNIT_TRACKING_MODE
    ? stockItemStatusUsable(item)
    : item.status === "available";

/** Whether a non-retired stock item is unavailable for order hire. */
export const isStockItemOutOfService = (item: StockItemAvailability): boolean =>
  !STOCK_ITEM_MACHINE.deletable(item) && !isStockItemUsable(item);

/* jscpd:ignore-start -- static data, not code */
/** The machine of a stock allocation on a customer booking. `active` says that
 *  the row still holds stock on the booking dates. `deletable` says that the
 *  row is terminal and a booking or item delete can prune it. */
export const STOCK_ALLOCATION_MACHINE = statusMachine({
  atlasId: "stock_allocations",
  eventIds: ["check_out", "return", "mark_lost", "cancel"],
  facts: {
    active: false,
    deletable: false,
  },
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
    checked_out: { active: true },
    lost: { deletable: true },
    reserved: { active: true },
    returned: { deletable: true },
  },
  statusIds: ["reserved", "checked_out", "returned", "cancelled", "lost"],
  what: "stock allocation",
});
/* jscpd:ignore-end */

export const StockAllocationStatusSchema =
  STOCK_ALLOCATION_MACHINE.StatusSchema;
export type StockAllocationStatus = v.InferOutput<
  typeof StockAllocationStatusSchema
>;
export type StockAllocationEvent = v.InferOutput<
  typeof STOCK_ALLOCATION_MACHINE.EventSchema
>;

/** The statuses in which an allocation still holds stock on its booking. */
export const ACTIVE_ALLOCATION_STATUSES =
  STOCK_ALLOCATION_MACHINE.statusesWhere((node) => node.active);

/** Whether an allocation still holds stock on its booking. */
export const isAllocationActive = STOCK_ALLOCATION_MACHINE.where(
  (node) => node.active,
);

/** The active statuses that a new allocation can start in. */
export const ALLOCATION_CREATE_STATUSES = ["reserved", "checked_out"] as const;
export const AllocationCreateStatusSchema = v.picklist(
  ALLOCATION_CREATE_STATUSES,
);
export type AllocationCreateStatus = v.InferOutput<
  typeof AllocationCreateStatusSchema
>;

/** The allocation transitions a delivery agent can trigger on a run sheet. */
export const DeliveryAllocationEventSchema = v.picklist([
  "check_out",
  "return",
]);
export type DeliveryAllocationEvent = v.InferOutput<
  typeof DeliveryAllocationEventSchema
>;

const directAllocationTargets = (
  status: StockAllocationStatus,
): readonly StockAllocationStatus[] =>
  Object.values(STOCK_ALLOCATION_MACHINE.moves[status]);

/** Whether `to` is `from` itself or reachable from `from` in the acyclic
 *  allocation machine (maximum path length 2). */
export const isAllocationStatusReachable = (
  from: StockAllocationStatus,
  to: StockAllocationStatus,
): boolean => {
  if (from === to) return true;
  const firstHop = directAllocationTargets(from);
  return (
    firstHop.includes(to) ||
    firstHop.some((mid) => directAllocationTargets(mid).includes(to))
  );
};

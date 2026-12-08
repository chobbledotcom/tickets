// effects: pure
/** The machines of a stock location and of a stock item. Each one holds the
 *  words of the `status` column, the events that an operator fires, and
 *  where each event moves each status. A cell that a table leaves out is a
 *  declared refusal. */

import * as v from "valibot";
import type { MachineMoves } from "#shared/schema-atlas/machine-spec.ts";
import {
  type StatusState,
  statusMachine,
} from "#shared/stock/status-machine.ts";

export const StockLocationStatusSchema = v.picklist([
  "active",
  "full",
  "quarantine",
  "maintenance",
  "retired",
]);
export type StockLocationStatus = v.InferOutput<
  typeof StockLocationStatusSchema
>;

/** The stored column that decides which node a location sits on. */
export type StockLocationState = StatusState<StockLocationStatus>;

/* jscpd:ignore-start -- static data, not code */
const locationEventIds = [
  "mark_full",
  "reopen",
  "quarantine",
  "start_maintenance",
  "retire",
] as const;
export type StockLocationEvent = (typeof locationEventIds)[number];

/** Every way a location can move. `retired` takes no event: a retired
 *  location is deleted, not opened again. */
export const STOCK_LOCATION_MOVES: MachineMoves<
  StockLocationStatus,
  StockLocationEvent
> = {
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
};

/** The facts of one status. `acceptsPutaway` says that new stock can go in.
 *  `requiresEmpty` says that a location must hold nothing before it enters
 *  the status. `deletable` says that an operator can delete the location. */
export const STOCK_LOCATION_MACHINE = statusMachine({
  atlasId: "stock_locations",
  eventIds: locationEventIds,
  facts: { acceptsPutaway: false, deletable: false, requiresEmpty: false },
  moves: STOCK_LOCATION_MOVES,
  statuses: [
    ["active", { acceptsPutaway: true }],
    ["full"],
    ["quarantine"],
    ["maintenance"],
    ["retired", { deletable: true, requiresEmpty: true }],
  ],
  what: "stock location",
});
/* jscpd:ignore-end */

/** The events as the schema page and the contract dump read them. */
export const STOCK_LOCATION_EVENTS = STOCK_LOCATION_MACHINE.events;

/** Whether new stock can go into a location in this state. */
export const stockLocationAcceptsPutaway = STOCK_LOCATION_MACHINE.where(
  (node) => node.acceptsPutaway,
);

/** The statuses that a location enters only while it holds nothing. A
 *  location in such a status also takes no new location. */
export const STOCK_LOCATION_EMPTY_STATUSES =
  STOCK_LOCATION_MACHINE.statusesWhere((node) => node.requiresEmpty);

/* jscpd:ignore-start -- static data, not code */
export const StockItemStatusSchema = v.picklist([
  "available",
  "reserved",
  "checked_out",
  "in_transit",
  "maintenance",
  "damaged",
  "missing",
  "retired",
]);
/* jscpd:ignore-end */
export type StockItemStatus = v.InferOutput<typeof StockItemStatusSchema>;

/** The status of an item that a create writes. */
export const NEW_STOCK_ITEM_STATUS = "available" satisfies StockItemStatus;

/* jscpd:ignore-start -- static data, not code */
const itemEventIds = [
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
] as const;
export type StockItemEvent = (typeof itemEventIds)[number];

/** Every way an item can move. `retired` takes no event: a retired item is
 *  deleted, not used again. */
export const STOCK_ITEM_MOVES: MachineMoves<StockItemStatus, StockItemEvent> = {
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
  },
  retired: {},
};

/** The fact of one status. `deletable` says that an operator can delete the
 *  item. */
export const STOCK_ITEM_MACHINE = statusMachine({
  atlasId: "stock_items",
  eventIds: itemEventIds,
  facts: { deletable: false },
  moves: STOCK_ITEM_MOVES,
  statuses: [
    ["available"],
    ["reserved"],
    ["checked_out"],
    ["in_transit"],
    ["maintenance"],
    ["damaged"],
    ["missing"],
    ["retired", { deletable: true }],
  ],
  what: "stock item",
});
/* jscpd:ignore-end */

/** The events as the schema page and the contract dump read them. */
export const STOCK_ITEM_EVENTS = STOCK_ITEM_MACHINE.events;

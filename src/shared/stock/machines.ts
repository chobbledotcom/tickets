// effects: pure
/** The machine of a stock location. It holds the words of the `status`
 *  column, the events that an operator fires, and where each event moves
 *  each status. A cell that the table leaves out is a declared refusal. */

import * as v from "valibot";
import {
  type MachineEvent,
  type MachineMoves,
  type MachineNode,
  machineRep,
  movesIn,
  nodeIdsWhere,
  refusingMove,
} from "#shared/schema-atlas/machine-spec.ts";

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
export type StockLocationState = { readonly status: StockLocationStatus };

/** The facts of one status. `acceptsPutaway` says that new stock can go in.
 *  `requiresEmpty` says that a location must hold nothing before it enters
 *  the status. `deletable` says that an operator can delete the location. */
export type StockLocationNode = MachineNode<
  StockLocationState,
  StockLocationStatus
> & {
  readonly acceptsPutaway: boolean;
  readonly deletable: boolean;
  readonly requiresEmpty: boolean;
};

const node = (
  status: StockLocationStatus,
  facts: Partial<Omit<StockLocationNode, "id" | "reps">> = {},
): StockLocationNode => ({
  acceptsPutaway: false,
  deletable: false,
  id: status,
  reps: [machineRep("stored", { status })],
  requiresEmpty: false,
  ...facts,
});

export const STOCK_LOCATION_NODES: readonly StockLocationNode[] = [
  node("active", { acceptsPutaway: true }),
  node("full"),
  node("quarantine"),
  node("maintenance"),
  node("retired", { deletable: true, requiresEmpty: true }),
];

const eventIds = [
  "mark_full",
  "reopen",
  "quarantine",
  "start_maintenance",
  "retire",
] as const;

export const StockLocationEventSchema = v.picklist(
  eventIds,
  `event must be one of: ${eventIds.join(", ")}`,
);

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
export type StockLocationEvent = v.InferOutput<typeof StockLocationEventSchema>;

const STOCK_LOCATION_MOVES_READER = movesIn(STOCK_LOCATION_MOVES);

/** The one move for a command. An empty cell is a refusal. */
export const stockLocationMoveOrRefusal = (
  from: StockLocationStatus,
  event: StockLocationEvent,
): StockLocationStatus | "refused" =>
  STOCK_LOCATION_MOVES_READER.expected(from, event, "");

/** Where one event moves a location. It throws for a cell that the table
 *  leaves out. */
const stockLocationMoveTo = refusingMove(
  () => STOCK_LOCATION_MOVES_READER,
  "stock location",
);

/** The events that move a location out of one status, in declaration order.
 *  The page offers one button for each. */
export const stockLocationEventsFrom = (
  from: StockLocationStatus,
): StockLocationEvent[] =>
  StockLocationEventSchema.options.filter(
    (event) => stockLocationMoveOrRefusal(from, event) !== "refused",
  );

/** A question about the state of a location that one fact of its node
 *  answers. */
const statusFact = (holds: (node: StockLocationNode) => boolean) => {
  const statuses = nodeIdsWhere(STOCK_LOCATION_NODES, holds);
  return ({ status }: StockLocationState): boolean => statuses.includes(status);
};

/** Whether an operator can delete the location in this state. */
export const stockLocationDeletable = statusFact((node) => node.deletable);

/** Whether new stock can go into a location in this state. */
export const stockLocationAcceptsPutaway = statusFact(
  (node) => node.acceptsPutaway,
);

/** The statuses that a location enters only while it holds nothing. A
 *  location in such a status also takes no new location. */
export const STOCK_LOCATION_EMPTY_STATUSES = nodeIdsWhere(
  STOCK_LOCATION_NODES,
  (node) => node.requiresEmpty,
);

export const STOCK_LOCATION_EVENTS: readonly MachineEvent<
  StockLocationState,
  StockLocationEvent
>[] = StockLocationEventSchema.options.map((id) => ({
  actor: "owner",
  id,
  labelKey: `schema.stock_locations.edge.${id}`,
  movesMoney: false,
  run: ({ status }) => ({ status: stockLocationMoveTo(status, id) }),
}));

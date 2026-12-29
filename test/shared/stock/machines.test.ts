/** The stock machines (the mirror and the graph tests): each event lands
 *  where the table of moves says, each absent cell refuses, and the graph of
 *  the moves holds. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  type MachineEvent,
  type MachineMoves,
  movesIn,
} from "#shared/schema-atlas/machine-spec.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  allowedItemEvents,
  STOCK_ALLOCATION_MACHINE,
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_EMPTY_STATUSES,
  STOCK_LOCATION_MACHINE,
  stockLocationAcceptsPutaway,
} from "#shared/stock/machines.ts";
import type { StatusNode, StatusState } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { machineGraph } from "#test-utils/machine-graph.ts";
import {
  registerConformanceSweep,
  registerTableChecks,
  terminalNodeIds,
} from "#test-utils/machine-spec.ts";

/* jscpd:ignore-start -- static data, not code */
/** The required destination of every permitted command. Omitted commands
 *  must be refused. These tables are independent of the production moves. */
const LOCATION_MOVES = {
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
} as const;

const ITEM_MOVES = {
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
    report_damaged: "damaged",
    report_missing: "missing",
    start_maintenance: "maintenance",
  },
  retired: {},
} as const;

/** Each status with the events that its page offers, in button order. */
const LOCATION_BUTTONS = {
  active: ["mark_full", "quarantine", "start_maintenance", "retire"],
  full: ["reopen", "quarantine", "start_maintenance"],
  maintenance: ["reopen", "quarantine", "retire"],
  quarantine: ["reopen", "start_maintenance", "retire"],
  retired: [],
};

const ITEM_BUTTONS = {
  available: [
    "check_out",
    "dispatch_transfer",
    "start_maintenance",
    "report_damaged",
    "report_missing",
    "retire",
  ],
  checked_out: [
    "check_in",
    "start_maintenance",
    "report_damaged",
    "report_missing",
  ],
  damaged: ["start_maintenance", "retire"],
  in_transit: ["arrive", "report_damaged", "report_missing"],
  maintenance: [
    "finish_maintenance",
    "report_damaged",
    "report_missing",
    "retire",
  ],
  missing: ["check_in", "retire"],
  reserved: ["start_maintenance", "report_damaged", "report_missing"],
  retired: [],
};

/** Each location status with its facts: stock can go in, stock that is out
 *  of use can go in, the location must be empty first, and an operator can
 *  delete it. */
const LOCATION_FACTS = {
  active: [true, true, false, false],
  full: [false, false, false, false],
  maintenance: [false, false, false, false],
  quarantine: [false, true, false, false],
  retired: [false, false, true, true],
};

/** Each item status with its facts: an operator can delete it, an operator
 *  can move it, and it is out of use. */
const ITEM_FACTS = {
  available: [false, true, false],
  checked_out: [false, false, false],
  damaged: [false, true, true],
  in_transit: [false, false, false],
  maintenance: [false, true, true],
  missing: [false, false, false],
  reserved: [false, true, false],
  retired: [true, false, false],
};
/* jscpd:ignore-end */

/** What one run of the suite reads: the production machine, and the tables
 *  that the test holds on its own. */
type Suite<Status extends string, Event extends string, Facts> = {
  readonly buttons: Readonly<Record<Status, readonly string[]>>;
  readonly declared: unknown;
  readonly events: readonly MachineEvent<StatusState<Status>, Event>[];
  readonly expectedMoves: MachineMoves<Status, Event>;
  readonly facts: Readonly<Record<Status, readonly boolean[]>>;
  readonly factsOf: (state: StatusState<Status>) => readonly boolean[];
  readonly label: string;
  readonly machine: {
    readonly deletableStatuses: readonly Status[];
    readonly EventSchema: v.GenericSchema<unknown, Event>;
    readonly eventsFrom: (from: Status) => Event[];
    readonly plan: (
      stored: StatusState<Status> & { revision: number },
      command: { event: Event; revision: number },
    ) => unknown;
    readonly start: Status;
    readonly StatusSchema: { readonly options: readonly Status[] };
  };
  readonly moves: MachineMoves<Status, Event>;
  readonly nodes: readonly StatusNode<Status, Facts>[];
  /** A move that the table permits: the source, the event, and the target. */
  readonly permitted: readonly [Status, Event, Status];
  readonly reachable: (
    from: Status,
    all: readonly Status[],
  ) => readonly Status[];
  /** An event that a terminal row refuses. */
  readonly refusedAtEnd: Event;
  readonly unknownEvent: string;
};

const statusMachineSuite = <Status extends string, Event extends string, Facts>(
  suite: Suite<Status, Event, Facts>,
): void => {
  const statuses = suite.nodes.map((node) => node.id);
  const terminals = statuses.filter((id) => suite.buttons[id].length === 0);
  const terminal = terminals[0]!;
  const spec = {
    events: suite.events,
    moves: suite.moves,
    nodeOf: (state: StatusState<Status>) => state.status,
    nodes: suite.nodes,
  };
  const graph = machineGraph({
    events: suite.events,
    label: suite.label,
    nodes: suite.nodes,
    targets: movesIn(suite.moves).targets,
  });

  describe(`${suite.label} machine`, () => {
    registerConformanceSweep({ ...spec, moves: suite.expectedMoves });
    registerTableChecks(spec, {
      events: suite.events.length,
      nodes: statuses.length,
      shapes: statuses.length,
    });

    it("the stock system declares this machine", () => {
      expect(suite.declared).toBe(suite.machine);
      expect([
        suite.machine.StatusSchema.options,
        suite.machine.start,
        suite.machine.deletableStatuses,
      ]).toEqual([statuses, statuses[0], terminals]);
    });

    it("offers the events of each status in button order", () => {
      expect(
        Object.fromEntries(
          statuses.map((status) => [status, suite.machine.eventsFrom(status)]),
        ),
      ).toEqual(suite.buttons);
    });

    it("plans the next revision and the target of a permitted move", () => {
      const [from, event, to] = suite.permitted;
      expect(
        suite.machine.plan(
          { revision: 2, status: from },
          { event, revision: 2 },
        ),
      ).toEqual({ ok: true, value: { revision: 3, status: to } });
    });

    it("refuses an old revision before it checks whether a move is allowed", () => {
      const stored = { revision: 2, status: terminal };
      const event = suite.refusedAtEnd;
      expect(
        [1, 2, 3].map((revision) =>
          suite.machine.plan(stored, { event, revision }),
        ),
      ).toEqual([
        { error: "stale", ok: false },
        { error: "refused", ok: false },
        { error: "stale", ok: false },
      ]);
    });

    it("gives each status its facts", () => {
      expect(
        Object.fromEntries(
          statuses.map((status) => [status, suite.factsOf({ status })]),
        ),
      ).toEqual(suite.facts);
    });

    it("each status stands for one stored row shape", () => {
      expect(
        suite.nodes.map((node) => node.reps.map((rep) => [rep.tag, rep.state])),
      ).toEqual(statuses.map((status) => [["stored", { status }]]));
    });

    it("names each event in the refusal of a body, and the status in the refusal of a run", () => {
      const names = suite.events.map((event) => event.id).join(", ");
      expect(
        v.safeParse(suite.machine.EventSchema, suite.unknownEvent).issues?.[0]
          .message,
      ).toBe(`event must be one of: ${names}`);
      const refused = suite.events.find(
        (event) => event.id === suite.refusedAtEnd,
      )!;
      expect(() => refused.run({ status: terminal })).toThrow(
        `A ${terminal} ${suite.label} refuses ${suite.refusedAtEnd}`,
      );
    });

    it("an owner fires each event, no event moves money, and each has a label on the schema page", () => {
      expect(
        suite.events.map((event) => [
          event.actor,
          event.movesMoney,
          event.labelKey,
        ]),
      ).toEqual(
        suite.events.map((event) => [
          "owner",
          false,
          `schema.${suite.label.replace(" ", "_")}s.edge.${event.id}`,
        ]),
      );
    });

    it("reaches only the permitted statuses from each open status", () => {
      for (const from of statuses.filter((id) => !terminals.includes(id))) {
        expect(graph.reachableFrom(from)).toEqual(
          new Set(suite.reachable(from, statuses)),
        );
      }
    });

    it("a terminal row has no way back", () => {
      expect(terminalNodeIds(spec)).toEqual(terminals);
      for (const end of terminals) expect(graph.successors(end)).toEqual([]);
    });
  });
};

statusMachineSuite({
  buttons: LOCATION_BUTTONS,
  declared: STOCK_SYSTEM.machines.location,
  events: STOCK_LOCATION_MACHINE.events,
  expectedMoves: LOCATION_MOVES,
  facts: LOCATION_FACTS,
  factsOf: (state) => [
    stockLocationAcceptsPutaway(state),
    STOCK_LOCATION_MACHINE.where((node) => node.holdsOutOfUse)(state),
    STOCK_LOCATION_EMPTY_STATUSES.includes(state.status),
    STOCK_LOCATION_MACHINE.deletable(state),
  ],
  label: "stock location",
  machine: STOCK_LOCATION_MACHINE,
  moves: STOCK_LOCATION_MACHINE.moves,
  nodes: STOCK_LOCATION_MACHINE.nodes,
  permitted: ["full", "reopen", "active"],
  reachable: (_, all) => all,
  refusedAtEnd: "reopen",
  unknownEvent: "close",
});

statusMachineSuite({
  buttons: ITEM_BUTTONS,
  declared: STOCK_SYSTEM.machines.item,
  events: STOCK_ITEM_MACHINE.events,
  expectedMoves: ITEM_MOVES,
  facts: ITEM_FACTS,
  factsOf: (state) => [
    STOCK_ITEM_MACHINE.deletable(state),
    STOCK_ITEM_MACHINE.where((node) => node.movable)(state),
    STOCK_ITEM_MACHINE.where((node) => node.outOfUse)(state),
  ],
  label: "stock item",
  machine: STOCK_ITEM_MACHINE,
  moves: STOCK_ITEM_MACHINE.moves,
  nodes: STOCK_ITEM_MACHINE.nodes,
  permitted: ["missing", "check_in", "available"],
  reachable: (from, all) =>
    all.filter((to) => to === from || to !== "reserved"),
  refusedAtEnd: "check_in",
  unknownEvent: "lose",
});

statusMachineSuite({
  buttons: {
    cancelled: [],
    checked_out: ["return", "mark_lost"],
    lost: [],
    reserved: ["check_out", "cancel"],
    returned: [],
  },
  declared: STOCK_SYSTEM.machines.allocation,
  events: STOCK_ALLOCATION_MACHINE.events,
  expectedMoves: {
    cancelled: {},
    checked_out: { mark_lost: "lost", return: "returned" },
    lost: {},
    reserved: { cancel: "cancelled", check_out: "checked_out" },
    returned: {},
  },
  facts: {
    cancelled: [true],
    checked_out: [false],
    lost: [true],
    reserved: [false],
    returned: [true],
  },
  factsOf: (state) => [STOCK_ALLOCATION_MACHINE.deletable(state)],
  label: "stock allocation",
  machine: STOCK_ALLOCATION_MACHINE,
  moves: STOCK_ALLOCATION_MACHINE.moves,
  nodes: STOCK_ALLOCATION_MACHINE.nodes,
  permitted: ["reserved", "cancel", "cancelled"],
  reachable: (from, all) =>
    from === "reserved" ? all : ["checked_out", "returned", "lost"],
  refusedAtEnd: "cancel",
  unknownEvent: "check_in",
});

it("keeps a checked out unit under the control of its booking", () => {
  expect(ACTIVE_ALLOCATION_STATUSES).toEqual(["reserved", "checked_out"]);
  const unit = { quantity: 1, status: "checked_out" } as const;
  expect(allowedItemEvents(unit, 0, true)).toEqual([]);
  expect(allowedItemEvents(unit, 0, false)).toEqual(ITEM_BUTTONS.checked_out);
});

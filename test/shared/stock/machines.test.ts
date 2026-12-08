/** The stock location machine (the mirror and the graph tests): each event lands where the table of moves
 *  says, each absent cell refuses, and the graph of the moves holds. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { derivedNodeIds, movesIn } from "#shared/schema-atlas/machine-spec.ts";
import { planStockLocationTransition } from "#shared/stock/commands.ts";
import {
  STOCK_LOCATION_EMPTY_STATUSES,
  STOCK_LOCATION_EVENTS,
  STOCK_LOCATION_MOVES,
  STOCK_LOCATION_NODES,
  StockLocationEventSchema,
  type StockLocationState,
  stockLocationDeletable,
  stockLocationEventsFrom,
} from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { machineGraph } from "#test-utils/machine-graph.ts";
import {
  registerConformanceSweep,
  registerTableChecks,
} from "#test-utils/machine-spec.ts";

/** The required destination of every permitted command. Omitted commands
 *  must be refused. This table is independent of the production moves. */
/* jscpd:ignore-start -- static data, not code */
const EXPECTED_MOVES = {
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
/** Each status with the events that its page offers, in button order. */
const BUTTONS = {
  active: ["mark_full", "quarantine", "start_maintenance", "retire"],
  full: ["reopen", "quarantine", "start_maintenance"],
  maintenance: ["reopen", "quarantine", "retire"],
  quarantine: ["reopen", "start_maintenance", "retire"],
  retired: [],
};

/** Each status with its facts: stock can go in, the location must be empty
 *  first, and an operator can delete it. */
const FACTS = {
  active: [true, false, false],
  full: [false, false, false],
  maintenance: [false, false, false],
  quarantine: [false, false, false],
  retired: [false, true, true],
};
/* jscpd:ignore-end */

const statuses = STOCK_LOCATION_NODES.map((node) => node.id);

const spec = {
  events: STOCK_LOCATION_EVENTS,
  moves: STOCK_LOCATION_MOVES,
  nodeOf: (state: StockLocationState) => state.status,
  nodes: STOCK_LOCATION_NODES,
};

const graph = machineGraph({
  events: STOCK_LOCATION_EVENTS,
  label: "stock location",
  nodes: STOCK_LOCATION_NODES,
  targets: movesIn(STOCK_LOCATION_MOVES).targets,
});

describe("stock location machine", () => {
  registerConformanceSweep({ ...spec, moves: EXPECTED_MOVES });
  registerTableChecks(spec, { events: 5, nodes: 5, shapes: 5 });

  it("the stock system declares this machine", () => {
    expect(STOCK_SYSTEM.machines.location).toEqual({
      events: STOCK_LOCATION_EVENTS,
      moves: STOCK_LOCATION_MOVES,
      nodes: STOCK_LOCATION_NODES,
      statuses,
    });
  });

  it("offers the events of each status in button order", () => {
    expect(
      Object.fromEntries(
        statuses.map((status) => [status, stockLocationEventsFrom(status)]),
      ),
    ).toEqual(BUTTONS);
  });

  it("plans the revision, target, and required check for children", () => {
    expect(
      planStockLocationTransition(
        { revision: 2, status: "active" },
        {
          event: "retire",
          revision: 2,
        },
      ),
    ).toEqual({
      ok: true,
      value: {
        blockedByChildren: "not_empty",
        changes: { revision: 3, status: "retired" },
      },
    });
  });

  it("refuses an old revision before it checks whether a move is allowed", () => {
    const retired = { revision: 2, status: "retired" } as const;
    expect(
      [1, 2].map((revision) =>
        planStockLocationTransition(retired, { event: "reopen", revision }),
      ),
    ).toEqual([
      { error: "stale", ok: false },
      { error: "refused", ok: false },
    ]);
  });

  it("gives each status its facts", () => {
    const facts = STOCK_LOCATION_NODES.map((node) => [
      node.id,
      [
        node.acceptsPutaway,
        STOCK_LOCATION_EMPTY_STATUSES.includes(node.id),
        stockLocationDeletable({ status: node.id }),
      ],
    ]);
    expect(Object.fromEntries(facts)).toEqual(FACTS);
  });

  it("each status stands for one stored row shape", () => {
    expect(
      STOCK_LOCATION_NODES.map((node) => node.reps.map((rep) => rep.tag)),
    ).toEqual(statuses.map(() => ["stored"]));
  });

  it("names each event in the refusal of a body, and the status in the refusal of a run", () => {
    expect(
      v.safeParse(StockLocationEventSchema, "close").issues?.[0].message,
    ).toBe(
      "event must be one of: mark_full, reopen, quarantine, start_maintenance, retire",
    );
    const reopen = STOCK_LOCATION_EVENTS.find(
      (event) => event.id === "reopen",
    )!;
    expect(() => reopen.run({ status: "retired" })).toThrow(
      "A retired stock location refuses reopen",
    );
  });

  it("an owner fires each event, and no event moves money", () => {
    expect(
      STOCK_LOCATION_EVENTS.map((event) => [event.actor, event.movesMoney]),
    ).toEqual(STOCK_LOCATION_EVENTS.map(() => ["owner", false]));
  });

  it("each status that takes an event can reach each other status", () => {
    const open = statuses.filter((status) => status !== "retired");
    expect(open.map((status) => graph.reachableFrom(status))).toEqual(
      open.map(() => new Set(statuses)),
    );
  });

  it("a retired location has no way back", () => {
    expect([
      derivedNodeIds(spec).terminal(),
      graph.successors("retired"),
    ]).toEqual([["retired"], []]);
  });
});

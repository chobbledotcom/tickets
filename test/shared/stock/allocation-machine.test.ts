/** Exhaustive conformance and graph checks for STOCK_ALLOCATION_MACHINE. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { movesIn } from "#shared/schema-atlas/machine-spec.ts";
import { stockAllocationAtlas } from "#shared/schema-atlas/stock-allocation.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  ALLOCATION_CREATE_STATUSES,
  isAllocationActive,
  isAllocationStatusReachable,
  isStockItemOutOfService,
  isStockItemUsable,
  STOCK_ALLOCATION_MACHINE,
  STOCK_ITEM_MACHINE,
  type StockAllocationStatus,
} from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { machineGraph } from "#test-utils/machine-graph.ts";
import {
  registerConformanceSweep,
  registerTableChecks,
  terminalNodeIds,
} from "#test-utils/machine-spec.ts";

/* jscpd:ignore-start -- static test oracle table */
const EXPECTED_MOVES = {
  cancelled: {},
  checked_out: { mark_lost: "lost", return: "returned" },
  lost: {},
  reserved: { cancel: "cancelled", check_out: "checked_out" },
  returned: {},
} as const;

const EXPECTED_REACHABLE: Readonly<
  Record<StockAllocationStatus, readonly StockAllocationStatus[]>
> = {
  cancelled: ["cancelled"],
  checked_out: ["checked_out", "returned", "lost"],
  lost: ["lost"],
  reserved: ["reserved", "checked_out", "returned", "cancelled", "lost"],
  returned: ["returned"],
};
/* jscpd:ignore-end */

describe("stock allocation machine", () => {
  const spec = {
    events: STOCK_ALLOCATION_MACHINE.events,
    moves: STOCK_ALLOCATION_MACHINE.moves,
    nodeOf: (state: { readonly status: StockAllocationStatus }) => state.status,
    nodes: STOCK_ALLOCATION_MACHINE.nodes,
  };
  const graph = machineGraph({
    events: STOCK_ALLOCATION_MACHINE.events,
    label: "stock allocation",
    nodes: STOCK_ALLOCATION_MACHINE.nodes,
    targets: movesIn(STOCK_ALLOCATION_MACHINE.moves).targets,
  });

  registerConformanceSweep({ ...spec, moves: EXPECTED_MOVES });
  registerTableChecks(spec, { events: 4, nodes: 5, shapes: 5 });

  it("declares the machine on STOCK_SYSTEM and partitions active vs deletable", () => {
    expect(STOCK_SYSTEM.machines.allocation).toBe(STOCK_ALLOCATION_MACHINE);
    expect(ACTIVE_ALLOCATION_STATUSES).toEqual(["reserved", "checked_out"]);
    expect(ALLOCATION_CREATE_STATUSES).toEqual(["reserved", "checked_out"]);
    expect(STOCK_ALLOCATION_MACHINE.deletableStatuses).toEqual([
      "returned",
      "cancelled",
      "lost",
    ]);
    for (const status of STOCK_ALLOCATION_MACHINE.StatusSchema.options) {
      expect(isAllocationActive({ status })).toBe(
        !STOCK_ALLOCATION_MACHINE.deletable({ status }),
      );
    }
  });

  it("is strictly acyclic and every state reaches a terminal state", () => {
    const terminals = new Set(terminalNodeIds(spec));
    expect(terminals).toEqual(new Set(["returned", "cancelled", "lost"]));
    expect(graph.reachableFrom("reserved")).toEqual(
      new Set(["reserved", "checked_out", "returned", "cancelled", "lost"]),
    );
    for (const status of STOCK_ALLOCATION_MACHINE.StatusSchema.options) {
      const reachable = graph.reachableFrom(status);
      expect([...reachable].some((node) => terminals.has(node))).toBe(true);
      for (const next of graph.successors(status)) {
        expect(graph.reachableFrom(next).has(status)).toBe(false);
      }
    }
  });

  it("computes reachability accurately for all 25 status pairs", () => {
    const all = STOCK_ALLOCATION_MACHINE.StatusSchema.options;
    for (const from of all) {
      const actual = all.filter((to) => isAllocationStatusReachable(from, to));
      expect(actual).toEqual(EXPECTED_REACHABLE[from]);
    }
  });

  it("classifies stock item usability and out-of-service facts cleanly", () => {
    const usable = STOCK_ITEM_MACHINE.StatusSchema.options.filter((status) =>
      isStockItemUsable({ status }),
    );
    const outOfService = STOCK_ITEM_MACHINE.StatusSchema.options.filter(
      (status) => isStockItemOutOfService({ status }),
    );
    expect(usable).toEqual(["available", "reserved", "checked_out"]);
    expect(outOfService).toEqual([
      "in_transit",
      "maintenance",
      "damaged",
      "missing",
    ]);
  });

  it("builds the schema atlas with all five states and both facts", () => {
    expect(stockAllocationAtlas.id).toBe("stock_allocations");
    expect(stockAllocationAtlas.states.map((state) => state.id)).toEqual([
      "reserved",
      "checked_out",
      "returned",
      "cancelled",
      "lost",
    ]);
  });
});

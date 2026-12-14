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

const ACTIVE = ["reserved", "checked_out"] as const;
const TERMINAL = ["returned", "cancelled", "lost"] as const;
const EXPECTED_REACHABLE: Readonly<
  Record<StockAllocationStatus, readonly StockAllocationStatus[]>
> = {
  cancelled: ["cancelled"],
  checked_out: ["checked_out", "returned", "lost"],
  lost: ["lost"],
  reserved: [...ACTIVE, ...TERMINAL],
  returned: ["returned"],
};
/* jscpd:ignore-end */

describe("stock allocation machine", () => {
  const { events, moves, nodes, StatusSchema } = STOCK_ALLOCATION_MACHINE;
  const spec = {
    events,
    moves,
    nodeOf: (state: { readonly status: StockAllocationStatus }) => state.status,
    nodes,
  };
  const graph = machineGraph({
    events,
    label: "stock allocation",
    nodes,
    targets: movesIn(moves).targets,
  });

  registerConformanceSweep({ ...spec, moves: EXPECTED_MOVES });
  registerTableChecks(spec, { events: 4, nodes: 5, shapes: 5 });

  it("partitions the allocation statuses into active and deletable", () => {
    expect(STOCK_SYSTEM.machines.allocation).toBe(STOCK_ALLOCATION_MACHINE);
    expect(ACTIVE_ALLOCATION_STATUSES).toEqual(ACTIVE);
    expect(ALLOCATION_CREATE_STATUSES).toEqual(ACTIVE);
    expect(STOCK_ALLOCATION_MACHINE.deletableStatuses).toEqual(TERMINAL);
    for (const status of StatusSchema.options) {
      expect(isAllocationActive({ status })).toBe(
        !STOCK_ALLOCATION_MACHINE.deletable({ status }),
      );
    }
  });

  it("has no cycles and reaches the expected states from each status", () => {
    const terminals = new Set(terminalNodeIds(spec));
    expect(terminals).toEqual(new Set(TERMINAL));
    const all = StatusSchema.options;
    expect(all).toEqual(EXPECTED_REACHABLE.reserved);
    for (const status of all) {
      const expected = EXPECTED_REACHABLE[status];
      const actual = all.filter((to) =>
        isAllocationStatusReachable(status, to),
      );
      expect(actual).toEqual(expected);
      const reachable = graph.reachableFrom(status);
      expect(reachable).toEqual(new Set(expected));
      expect([...reachable].some((node) => terminals.has(node))).toBe(true);
      for (const next of graph.successors(status)) {
        expect(graph.reachableFrom(next).has(status)).toBe(false);
      }
    }
  });

  it("classifies usable and out-of-service stock for unit and bulk items", () => {
    const cases = [
      [isStockItemUsable, "unit", ["available", "reserved", "checked_out"]],
      [
        isStockItemOutOfService,
        "unit",
        ["in_transit", "maintenance", "damaged", "missing"],
      ],
      [isStockItemUsable, "bulk", ["available"]],
      [
        isStockItemOutOfService,
        "bulk",
        [
          "reserved",
          "checked_out",
          "in_transit",
          "maintenance",
          "damaged",
          "missing",
        ],
      ],
    ] as const;
    const statuses = STOCK_ITEM_MACHINE.StatusSchema.options;
    for (const [matches, trackingMode, expected] of cases) {
      const actual = statuses.filter((status) =>
        matches({ status, trackingMode }),
      );
      expect(actual).toEqual(expected);
    }
  });

  it("lists all five states in the schema atlas", () => {
    expect(stockAllocationAtlas.id).toBe("stock_allocations");
    expect(stockAllocationAtlas.states.map((state) => state.id)).toEqual(
      EXPECTED_REACHABLE.reserved,
    );
  });
});

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { SERVICE_COST_MACHINE } from "#db/attendees/service-cost-machine-spec.ts";
import { planServiceCostAdjustment } from "#db/attendees/service-cost-rules.ts";
import { movesIn } from "#shared/schema-atlas/machine-spec.ts";
import { machineGraph } from "#test-utils/machine-graph.ts";
import {
  registerConformanceSweep,
  registerTableChecks,
} from "#test-utils/machine-spec.ts";

const { events, moves, nodes } = SERVICE_COST_MACHINE;
const graph = machineGraph({
  events,
  label: "service event cost",
  nodes,
  targets: movesIn(moves).targets,
});

const checkTransition = (
  amount: number,
  event: (typeof events)[number],
  expected: string,
) => {
  const target = event.target(amount);
  const plan = planServiceCostAdjustment(
    {
      account: { id: "3", type: "cost" },
      amount,
      costId: 7,
      occurredAt: "2026-08-01T00:00:00Z",
      revision: 9,
    },
    target,
    event.fresh ? 9 : 7,
  );
  if (expected === "refused") {
    expect(plan).toEqual(
      amount === 0 ? { kind: "reversed" } : { amount, kind: "stale" },
    );
  } else {
    expect(plan.kind).toBe(target === amount ? "saved" : "post");
    expect(expected).toBe(target === 0 ? "reversed" : "active");
  }
};

describe("Service event cost adjustments", () => {
  registerTableChecks(SERVICE_COST_MACHINE, { events: 4, nodes: 2, shapes: 3 });
  registerConformanceSweep(SERVICE_COST_MACHINE);

  it("can reverse a cost but cannot reopen it or send a payment", () => {
    expect(graph.reachableFrom("active")).toEqual(
      new Set(["active", "reversed"]),
    );
    expect(graph.reachableFrom("reversed")).toEqual(new Set(["reversed"]));
    expect(events.filter((event) => event.movesMoney)).toEqual([]);
  });

  const reader = movesIn(moves);
  for (const node of nodes) {
    for (const { state: amount, tag } of node.reps) {
      for (const event of events) {
        it(`${tag}: ${event.id} follows the declared ledger transition`, () => {
          checkTransition(
            amount,
            event,
            reader.expected(node.id, event.id, tag),
          );
        });
      }
    }
  }
});

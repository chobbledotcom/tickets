import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  RECOVERY_EVENTS,
  RECOVERY_MOVES,
  RECOVERY_NODES,
  recoveryMoveTo,
  recoveryNodeOf,
  recoveryRowAfter,
  type SumupRecoveryState,
} from "#payment/sumup-recovery-machine-spec.ts";
import { movesIn } from "#shared/schema-atlas/machine-spec.ts";
import { machineGraph } from "#test-utils/machine-graph.ts";
import { terminalNodeIds } from "#test-utils/machine-spec.ts";

const graph = machineGraph({
  events: RECOVERY_EVENTS,
  label: "sumup recovery",
  nodes: RECOVERY_NODES,
  targets: movesIn(RECOVERY_MOVES).targets,
});

/** The closed nodes, read off the declared table the way production reads
 * its own derived lists. */
const RECOVERY_TERMINAL = terminalNodeIds({
  events: RECOVERY_EVENTS,
  moves: RECOVERY_MOVES,
  nodes: RECOVERY_NODES,
});

describe("sumup recovery machine graph", () => {
  it("every node is reachable from a freshly staged row", () => {
    const reached = graph.reachableFrom("staged");
    for (const node of RECOVERY_NODES) {
      expect(reached.has(node.id), `${node.id} is unreachable`).toBe(true);
    }
  });

  it("every node can still reach a closed answer", () => {
    for (const node of RECOVERY_NODES) {
      const reached = graph.reachableFrom(node.id);
      const closes = RECOVERY_TERMINAL.some((id) => reached.has(id));
      expect(closes, `${node.id} can never be closed`).toBe(true);
    }
  });

  it("a closed row has no way back out", () => {
    for (const id of RECOVERY_TERMINAL) {
      expect([...graph.reachableFrom(id)], id).toEqual([id]);
    }
  });
});

describe("recoveryNodeOf", () => {
  it("reads a staged row from its missing checkout id", () => {
    expect(recoveryNodeOf({ recoveryState: "staged", sumupId: "" })).toBe(
      "staged",
    );
  });

  for (const state of ["waiting", "owed", "unpaid", "finished"] as const) {
    it(`reads a ${state} row from its checkout id`, () => {
      expect(recoveryNodeOf({ recoveryState: state, sumupId: "chk_1" })).toBe(
        state,
      );
    });
  }

  it("refuses a staged row that already has a checkout id", () => {
    expect(() =>
      recoveryNodeOf({ recoveryState: "staged", sumupId: "chk_1" }),
    ).toThrow("cannot be staged with a checkout id");
  });

  it("refuses a checked row that has no checkout id", () => {
    expect(() =>
      recoveryNodeOf({ recoveryState: "owed", sumupId: "" }),
    ).toThrow("cannot be owed with no checkout id");
  });
});

describe("recoveryMoveTo", () => {
  it("names the row and the event it refused", () => {
    expect(() => recoveryMoveTo("finished", "read_paid_booked")).toThrow(
      "A finished SumUp checkout refuses read_paid_booked",
    );
  });

  it("gives a created checkout its id and its live state at once", () => {
    expect(
      recoveryRowAfter(
        { recoveryState: "staged", sumupId: "" },
        "checkout_created",
        "chk_new",
      ),
    ).toEqual({ recoveryState: "waiting", sumupId: "chk_new" });
  });

  it("refuses to create a checkout that was given no id", () => {
    // The move would leave a waiting row with no id — a shape no reader
    // accepts, so it is raised here rather than written.
    expect(() =>
      recoveryRowAfter(
        { recoveryState: "staged", sumupId: "" },
        "checkout_created",
        "",
      ),
    ).toThrow("cannot be waiting with no checkout id");
  });

  it("keeps the checkout id on every later move", () => {
    const moved: SumupRecoveryState = recoveryMoveTo(
      "waiting",
      "read_paid_unsettled",
    );
    expect(moved).toBe("owed");
    expect(
      recoveryRowAfter(
        { recoveryState: "waiting", sumupId: "chk_kept" },
        "read_paid_unsettled",
        "chk_ignored",
      ),
    ).toEqual({ recoveryState: "owed", sumupId: "chk_kept" });
  });
});

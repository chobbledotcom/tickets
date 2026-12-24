import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  RECOVERY_EVENTS,
  RECOVERY_MOVES,
  RECOVERY_NODES,
  type RecoveryEventId,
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

/** A failed or pending answer cannot undo a payment that SumUp already reported. */
const expectedAfterCheck = (
  state: SumupRecoveryState,
  event: Exclude<RecoveryEventId, "checkout_created">,
): SumupRecoveryState | "refused" => {
  switch (event) {
    case "read_pending":
    case "read_expired_or_failed":
      if (state === "owed") return "refused";
      return event === "read_pending" ? "waiting" : "unpaid";
    case "read_paid_unreadable":
    case "read_unavailable":
      return state;
    case "read_paid_unsettled":
    case "read_paid_contradiction":
      return "owed";
    case "read_paid_booked":
    case "read_paid_settled":
      return "finished";
  }
};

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

  it("a paid row can only stay owed or finish, however many checks follow", () => {
    expect(graph.reachableFrom("owed")).toEqual(new Set(["owed", "finished"]));
  });

  it("checks preserve the provider id and never discard earlier paid evidence", () => {
    const sumupId = "chk_lost_callback";
    const waiting = recoveryRowAfter(
      { recoveryState: "staged", sumupId: "" },
      "checkout_created",
      sumupId,
    );
    const owed = graph.eventById("read_paid_unsettled").run({ ...waiting });
    expect(waiting).toEqual({ recoveryState: "waiting", sumupId });
    expect(owed).toEqual({ recoveryState: "owed", sumupId });

    for (const event of RECOVERY_EVENTS) {
      const { id, kind, run } = event;
      if (id === "checkout_created") {
        expect(kind).toBe("create");
        continue;
      }
      expect(kind, id).toBe("check");
      for (const source of [waiting, owed]) {
        const row = { ...source };
        const cell = `${source.recoveryState} × ${id}`;
        const recoveryState = expectedAfterCheck(source.recoveryState, id);
        if (recoveryState === "refused") {
          expect(() => run(row), cell).toThrow(`refuses ${id}`);
        } else {
          expect(run(row), cell).toEqual({ recoveryState, sumupId });
        }
        expect(row, cell).toEqual(source);
      }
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

    it(`refuses a ${state} row with no checkout id`, () => {
      expect(() =>
        recoveryNodeOf({ recoveryState: state, sumupId: "" }),
      ).toThrow(`cannot be ${state} with no checkout id`);
    });
  }

  it("refuses a staged row that already has a checkout id", () => {
    expect(() =>
      recoveryNodeOf({ recoveryState: "staged", sumupId: "chk_1" }),
    ).toThrow("cannot be staged with a checkout id");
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

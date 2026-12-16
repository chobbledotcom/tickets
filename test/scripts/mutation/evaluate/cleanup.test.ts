import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stateCell } from "#scripts/fp.ts";
import { TEST_STATE_DIR_ENV } from "#test-utils/test-state-env.ts";
import { evaluateIntegration, setup } from "./fixtures.ts";

describe("mutant evaluation integration cleanup", () => {
  it("preserves both test-run and state-cleanup errors in an AggregateError", async () => {
    const state = setup();
    const runError = new Error("integration runner failed");
    const cleanupError = new Error("state cleanup failed");
    const runs = stateCell(0);

    const thrown = await evaluateIntegration({
      ...state,
      deps: {
        ...state.deps,
        createState: () =>
          Promise.resolve({
            state: {
              cleanup: () => Promise.reject(cleanupError),
              env: { [TEST_STATE_DIR_ENV]: "/mutant-state" },
            },
            status: "ready",
          }),
        runTests: () =>
          runs.update((count) => count + 1) === 1
            ? Promise.resolve({ durationMs: 1, outcome: "passed" })
            : Promise.reject(runError),
      },
    }).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([runError, cleanupError]);
    expect(state.writes).toEqual([" false ", "true"]);
  });
});

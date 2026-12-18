import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type MutationPhase,
  measurePhase,
  runTestStages,
} from "#scripts/mutation/phases.ts";
import type { Status } from "#scripts/mutation/summary.ts";

const takeFirst = <Value>(values: Value[]): Value => {
  const value = values.shift();
  if (value === undefined) throw new Error("Expected another test value");
  return value;
};

describe("mutation phases", () => {
  it("records an exact phase duration", async () => {
    const times = [10, 34];
    const measured = await measurePhase(
      "lint",
      () => Promise.resolve(7),
      () => takeFirst(times),
    );
    expect(measured).toEqual({
      timing: { durationMs: 24, phase: "lint" },
      value: 7,
    });
  });

  it("skips later stages when an earlier stage detects the mutant", async () => {
    const calls: MutationPhase[] = [];
    const result = await runTestStages([
      () => {
        calls.push("direct-tests");
        return Promise.resolve({
          detectedBy: "direct-tests",
          status: "killed",
          timings: [{ durationMs: 4, phase: "direct-tests" }],
        });
      },
      () => {
        calls.push("integration-tests");
        return Promise.resolve({
          detectedBy: null,
          status: "survived",
          timings: [{ durationMs: 9, phase: "integration-tests" }],
        });
      },
    ]);
    expect(calls).toEqual(["direct-tests"]);
    expect(result.detectedBy).toBe("direct-tests");
    expect(result.status).toBe("killed");
    expect(result.timings).toEqual([{ durationMs: 4, phase: "direct-tests" }]);
  });

  it("runs later stages for earlier-stage survivors", async () => {
    const calls: MutationPhase[] = [];
    const statuses: Status[] = ["survived", "survived", "killed"];
    const stage =
      (
        phase: "direct-tests" | "integration-tests" | "spec-tests",
        durationMs: number,
      ) =>
      () => {
        calls.push(phase);
        const status = takeFirst(statuses);
        return Promise.resolve({
          detectedBy: status === "killed" ? phase : null,
          status,
          timings: [{ durationMs, phase }],
        });
      };
    const result = await runTestStages([
      stage("direct-tests", 2),
      stage("integration-tests", 9),
      stage("spec-tests", 15),
    ]);
    expect(calls).toEqual(["direct-tests", "integration-tests", "spec-tests"]);
    expect(result).toEqual({
      detectedBy: "spec-tests",
      status: "killed",
      timings: [
        { durationMs: 2, phase: "direct-tests" },
        { durationMs: 9, phase: "integration-tests" },
        { durationMs: 15, phase: "spec-tests" },
      ],
    });
  });

  it("returns survived with empty timings when there are no stages", async () => {
    expect(await runTestStages([])).toEqual({
      detectedBy: null,
      status: "survived",
      timings: [],
    });
  });

  it("accumulates timings when every stage survives", async () => {
    const result = await runTestStages([
      () =>
        Promise.resolve({
          detectedBy: null,
          status: "survived",
          timings: [{ durationMs: 1, phase: "direct-tests" }],
        }),
      () =>
        Promise.resolve({
          detectedBy: null,
          status: "survived",
          timings: [{ durationMs: 3, phase: "integration-tests" }],
        }),
    ]);
    expect(result).toEqual({
      detectedBy: null,
      status: "survived",
      timings: [
        { durationMs: 1, phase: "direct-tests" },
        { durationMs: 3, phase: "integration-tests" },
      ],
    });
  });
});

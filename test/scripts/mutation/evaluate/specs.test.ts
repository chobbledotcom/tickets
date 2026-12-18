import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { stateCell } from "#scripts/fp.ts";
import type { BaselineFailure } from "#scripts/mutation/baseline.ts";
import {
  type BroadTestSuites,
  type EvaluationDeps,
  evaluateMutantTests,
  type FileMutationPlan,
} from "#scripts/mutation/evaluate.ts";
import type { TestRunResult } from "#scripts/mutation/execution.ts";
import { TEST_STATE_DIR_ENV } from "#test-utils/test-state-env.ts";
import { mutant, plan, runConfig, setup } from "./fixtures.ts";

const SPEC_FILES = ["specs/a.feature"] as const;
const BASELINE_LIMIT_MS = 600_000;

const evaluateWithSpecs = (
  state: ReturnType<typeof setup>,
  limit: ReturnType<typeof stateCell<number | null>>,
  options: {
    deps?: Partial<EvaluationDeps>;
    integrationTestFiles?: string[];
    planChanges?: Partial<FileMutationPlan>;
    signal?: AbortSignal;
  } = {},
) => {
  const broad: BroadTestSuites = {
    integrationTestFiles: options.integrationTestFiles ?? [],
    specs: { baselineLimit: limit, files: SPEC_FILES },
  };
  return evaluateMutantTests(
    plan({
      directTestFiles: [],
      rebuildTestState: false,
      ...options.planChanges,
    }),
    mutant,
    runConfig,
    broad,
    options.signal ?? new AbortController().signal,
    [],
    { ...state.deps, ...options.deps },
  );
};

describe("mutant evaluation with Cucumber Features", () => {
  it("baselines Features on demand after earlier stages survive and caches the limit", async () => {
    const state = setup();
    const limit = stateCell<number | null>(null);
    const runNumber = stateCell(0);
    const seenLimits = stateCell<Array<number | null>>([]);
    const recordedRuns = stateCell<
      Array<{ env: Record<string, string>; files: string[] }>
    >([]);
    const deps: Partial<EvaluationDeps> = {
      runTests: ({ env, limitMs, testFiles }) => {
        const n = runNumber.update((count) => count + 1);
        seenLimits.update((entries) => [...entries, limitMs]);
        recordedRuns.update((entries) => [
          ...entries,
          { env, files: testFiles },
        ]);
        // 1: direct pass, 2: integration pass, 3: unmutated spec baseline pass,
        // 4: mutant spec kill; second mutant: 5: direct, 6: integration, 7: spec kill.
        const outcome = n === 4 || n === 7 ? "failed" : "passed";
        return Promise.resolve({ durationMs: 5, outcome });
      },
    };
    using _log = stub(console, "log", () => {});

    const run = () =>
      evaluateWithSpecs(state, limit, {
        deps,
        integrationTestFiles: ["test/blackbox/a.test.ts"],
        planChanges: { directTestFiles: ["test/shared/example.test.ts"] },
      });

    const first = await run();
    expect(first).toEqual({
      detectedBy: "spec-tests",
      status: "killed",
      timings: [
        { durationMs: 5, phase: "direct-tests" },
        { durationMs: 5, phase: "integration-tests" },
        { durationMs: 5, phase: "spec-tests" },
      ],
    });
    expect(limit.get()).not.toBeNull();
    expect(state.writes).toEqual([" false ", "true", " false ", "true"]);
    expect(seenLimits.get()[2]).toBe(BASELINE_LIMIT_MS);
    expect(seenLimits.get()[3]).toBe(limit.get());

    const second = await run();
    expect(second.status).toBe("killed");
    expect(second.detectedBy).toBe("spec-tests");
    expect(state.writes).toHaveLength(6);
    expect(recordedRuns.get()).toHaveLength(7);
  });

  it("skips the on-demand spec baseline when an earlier stage kills the mutant", async () => {
    const state = setup();
    const limit = stateCell<number | null>(null);
    const recordedRuns = stateCell<string[][]>([]);

    const result = await evaluateWithSpecs(state, limit, {
      deps: {
        runTests: ({ testFiles }) => {
          recordedRuns.update((entries) => [...entries, testFiles]);
          return Promise.resolve({ durationMs: 2, outcome: "failed" });
        },
      },
      integrationTestFiles: ["test/blackbox/a.test.ts"],
      planChanges: { directTestFiles: ["test/shared/example.test.ts"] },
    });

    expect(result.status).toBe("killed");
    expect(result.detectedBy).toBe("direct-tests");
    expect(limit.get()).toBeNull();
    expect(recordedRuns.get()).toHaveLength(1);
  });

  it("shares one mutant test state across integration and spec stages", async () => {
    const state = setup();
    const stateBuilds = stateCell(0);
    const limit = stateCell<number | null>(null);
    using _log = stub(console, "log", () => {});

    const result = await evaluateWithSpecs(state, limit, {
      deps: {
        createState: (env, signal) => {
          stateBuilds.update((count) => count + 1);
          return state.deps.createState(env, signal);
        },
      },
      integrationTestFiles: ["test/blackbox/a.test.ts"],
      planChanges: { rebuildTestState: true },
    });

    expect(result.status).toBe("survived");
    expect(stateBuilds.get()).toBe(1);
    expect(state.cleaned).toEqual(["state"]);
    expect(state.runs).toEqual([
      {
        env: { [TEST_STATE_DIR_ENV]: "/mutant-state" },
        files: ["test/blackbox/a.test.ts"],
      },
      { env: runConfig.env, files: [...SPEC_FILES] },
      {
        env: { [TEST_STATE_DIR_ENV]: "/mutant-state" },
        files: [...SPEC_FILES],
      },
    ]);
  });

  it("restores file and assets before baseline and re-applies both before mutant spec run", async () => {
    const state = setup();
    const timeline = stateCell<string[]>([]);
    const limit = stateCell<number | null>(null);
    using _log = stub(console, "log", () => {});

    const result = await evaluateWithSpecs(state, limit, {
      deps: {
        runTests: ({ testFiles }) => {
          timeline.update((entries) => [
            ...entries,
            `run:${testFiles.join(",")}`,
          ]);
          return Promise.resolve({ durationMs: 1, outcome: "passed" });
        },
        write: (_file, content) => {
          timeline.update((entries) => [...entries, `write:${content.trim()}`]);
          return Promise.resolve();
        },
      },
      planChanges: {
        assets: {
          rebuild: () => {
            timeline.update((entries) => [...entries, "rebuild"]);
            return Promise.resolve(true);
          },
          restore: () => {
            timeline.update((entries) => [...entries, "restore"]);
            return Promise.resolve();
          },
        },
      },
    });

    expect(result.status).toBe("survived");
    expect(timeline.get()).toEqual([
      "write:false",
      "rebuild",
      "write:true",
      "restore",
      "run:specs/a.feature",
      "write:false",
      "rebuild",
      "run:specs/a.feature",
      "write:true",
      "restore",
    ]);
  });

  it("stops with baselineFailure when the unmutated spec baseline fails or freezes", async () => {
    const cases: [TestRunResult, BaselineFailure][] = [
      [
        {
          durationMs: 4,
          failure: { batch: [...SPEC_FILES], output: "scenario broke" },
          outcome: "failed",
        },
        {
          message: "Unmutated specs/a.feature failed.",
          output: "scenario broke",
        },
      ],
      [
        {
          durationMs: 4,
          frozen: {
            batch: [...SPEC_FILES],
            durationMs: BASELINE_LIMIT_MS + 1,
            limitMs: BASELINE_LIMIT_MS,
          },
          outcome: "cancelled",
        },
        {
          message: `Unmutated specs/a.feature ran past its ${BASELINE_LIMIT_MS}ms limit.`,
        },
      ],
    ];

    for (const [baselineOutcome, expectedFailure] of cases) {
      const state = setup();
      const limit = stateCell<number | null>(null);

      const result = await evaluateWithSpecs(state, limit, {
        deps: { runTests: () => Promise.resolve(baselineOutcome) },
      });
      expect(result).toEqual({
        baselineFailure: expectedFailure,
        detectedBy: null,
        status: "cancelled",
        timings: [],
      });
      expect(limit.get()).toBeNull();
    }
  });

  it("propagates frozen on a mutant spec batch without baselineFailure", async () => {
    const state = setup();
    const limit = stateCell<number | null>(500);
    const frozenBatch = {
      batch: [...SPEC_FILES],
      durationMs: 700,
      limitMs: 500,
    };

    const result = await evaluateWithSpecs(state, limit, {
      deps: {
        runTests: () =>
          Promise.resolve({
            durationMs: 700,
            frozen: frozenBatch,
            outcome: "cancelled",
          }),
      },
    });
    expect(result).toEqual({
      detectedBy: null,
      frozen: frozenBatch,
      status: "cancelled",
      timings: [{ durationMs: 700, phase: "spec-tests" }],
    });
  });

  it("cancels without baselineFailure or mutant re-apply when aborted during spec baseline", async () => {
    const state = setup();
    const controller = new AbortController();
    const limit = stateCell<number | null>(null);

    const result = await evaluateWithSpecs(state, limit, {
      deps: {
        runTests: () => {
          controller.abort();
          return Promise.resolve({ durationMs: 4, outcome: "passed" });
        },
      },
      signal: controller.signal,
    });

    expect(result).toEqual({
      detectedBy: null,
      status: "cancelled",
      timings: [],
    });
    expect(limit.get()).toBeNull();
    // Mutant written, restored for baseline, restored by cleanup (never re-applied).
    expect(state.writes).toEqual([" false ", "true", "true"]);
  });

  it("handles asset rebuild abort or unexpected failure after the spec baseline cleanly", async () => {
    const runWithSecondRebuildFailure = (abortOnSecond: boolean) => {
      const state = setup();
      const controller = new AbortController();
      const builds = stateCell(0);
      const restores = stateCell(0);
      const limit = stateCell<number | null>(null);
      const evaluation = evaluateWithSpecs(state, limit, {
        planChanges: {
          assets: {
            rebuild: () => {
              const count = builds.update((n) => n + 1);
              if (count === 2) {
                if (abortOnSecond) controller.abort();
                return Promise.resolve(false);
              }
              return Promise.resolve(true);
            },
            restore: () => {
              restores.update((n) => n + 1);
              return Promise.resolve();
            },
          },
        },
        signal: controller.signal,
      });
      return { evaluation, restores, state };
    };
    using _log = stub(console, "log", () => {});

    const aborted = runWithSecondRebuildFailure(true);
    const abortedResult = await aborted.evaluation;
    expect(abortedResult).toEqual({
      detectedBy: null,
      status: "cancelled",
      timings: [{ durationMs: expect.any(Number), phase: "asset-build" }],
    });
    expect(aborted.state.runs).toHaveLength(1);
    expect(aborted.state.writes.at(-1)).toBe("true");
    expect(aborted.restores.get()).toBe(2);

    const broken = runWithSecondRebuildFailure(false);
    await expect(broken.evaluation).rejects.toThrow(
      "Browser bundle rebuild failed while re-applying mutant",
    );
    expect(broken.state.runs).toHaveLength(1);
    expect(broken.state.writes.at(-1)).toBe("true");
    expect(broken.restores.get()).toBe(2);
  });
});

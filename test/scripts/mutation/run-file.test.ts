import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { stateCell } from "#scripts/fp.ts";
import type { BaselineFailure } from "#scripts/mutation/baseline.ts";
import type { FileMutationPlan } from "#scripts/mutation/evaluate.ts";
import type { Mutant } from "#scripts/mutation/generate.ts";
import { mutantKey } from "#scripts/mutation/ignore.ts";
import {
  type FileRunOptions,
  runFileMutants,
} from "#scripts/mutation/run-file.ts";
import type { StaticEvaluation } from "#scripts/mutation/static.ts";
import type { Status } from "#scripts/mutation/summary.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

type FileRunDeps = NonNullable<Parameters<typeof runFileMutants>[3]>;
type MutantLoopContext = Parameters<typeof runFileMutants>[2];

const mutants = Array.from(
  { length: 4 },
  (_, index): Mutant => ({
    anchor: `mutant-${index}`,
    column: 1,
    end: 4,
    line: 1,
    newOperator: index % 2 === 0 ? "false" : "null",
    operator: "true",
    start: 0,
  }),
);

const plan: FileMutationPlan = {
  assets: null,
  directTestFiles: ["test/source.test.ts"],
  file: "/work/source.ts",
  mutants,
  original: "true",
  rebuildTestState: false,
};

const emptyCounts = (): Record<Status, number> => ({
  ignored: 0,
  killed: 0,
  survived: 0,
});

const options = (changes: Partial<FileRunOptions> = {}): FileRunOptions => ({
  abortSignal: new AbortController().signal,
  batchJobs: 2,
  ignoreList: { entries: [], keys: new Set() },
  integrationTestFiles: ["test/integration/source.test.ts"],
  isAborted: () => false,
  originals: new Map(),
  results: [],
  specTestFiles: [],
  staticJobs: 3,
  staticWorkerParent: "/workers",
  testFiles: ["test/source.test.ts"],
  ...changes,
});

const context = (
  changes: Partial<MutantLoopContext> = {},
): MutantLoopContext => ({
  counts: emptyCounts(),
  gates: [],
  specBaselineLimit: stateCell<number | null>(null),
  timings: [{ file: "test/source.test.ts", ms: 5 }],
  totalMutants: plan.mutants.length,
  unconfirmedKeys: new Set(),
  ...changes,
});

const staticResult = (
  mutant: Mutant,
  status: StaticEvaluation["status"],
  durationMs = 5,
): StaticEvaluation => ({
  detectedBy: status === "killed" ? "lint" : null,
  mutant,
  status,
  timings: [{ durationMs, phase: "lint" }],
});

const dependencies = (changes: Partial<FileRunDeps> = {}): FileRunDeps => ({
  evaluateStatic: () => Promise.resolve([]),
  evaluateTests: () => Promise.reject(new Error("Unexpected test evaluation")),
  ...changes,
});

const withStaticSurvivor = (changes: Partial<FileRunDeps> = {}): FileRunDeps =>
  dependencies({
    evaluateStatic: () =>
      Promise.resolve([staticResult(mutants[0]!, "survived")]),
    ...changes,
  });

const expectNoResult = async (
  opts: FileRunOptions,
  deps: FileRunDeps,
): Promise<void> => {
  await runFileMutants(plan, opts, context(), deps);
  expect(opts.results).toEqual([]);
  expect(opts.originals.size).toBe(0);
};

describe("mutation file coordinator", () => {
  it("reports ordered static and test outcomes", async () => {
    const opts = options({
      ignoreList: {
        entries: [],
        keys: new Set([mutantKey(plan.file, mutants[3]!)]),
      },
    });
    const ctx = context();
    const tested: string[] = [];
    const lines: string[] = [];
    using _log = stub(console, "log", (line: unknown) => {
      lines.push(String(line));
    });
    const deps = dependencies({
      evaluateStatic: (runnable, _gates, config) => {
        expect(runnable.mutants.map(({ anchor }) => anchor)).toEqual([
          "mutant-0",
          "mutant-1",
          "mutant-2",
        ]);
        expect(config.jobs).toBe(3);
        expect(config.workerParent).toBe("/workers");
        return Promise.resolve([
          staticResult(mutants[0]!, "killed"),
          staticResult(mutants[1]!, "survived"),
          staticResult(mutants[2]!, "survived"),
          staticResult(mutants[3]!, "survived"),
        ]);
      },
      evaluateTests: (_plan, mutant, run, broad, signal, timings) => {
        tested.push(mutant.anchor);
        expect(run.batchJobs).toBe(2);
        expect(run.limitMs).toBeNull();
        expect(run.testFiles).toEqual(opts.testFiles);
        expect(run.plan?.(run.testFiles)).toEqual([
          { files: ["test/source.test.ts"], ms: 5 },
        ]);
        expect(broad).toEqual({
          integrationTestFiles: opts.integrationTestFiles,
        });
        expect(signal.aborted).toBe(false);
        return Promise.resolve({
          detectedBy: null,
          status: "survived",
          timings: [...timings, { durationMs: 4, phase: "direct-tests" }],
        });
      },
    });

    await runFileMutants(plan, opts, ctx, deps);

    expect(
      opts.results.map(({ mutant, status }) => [mutant.anchor, status]),
    ).toEqual([
      ["mutant-0", "killed"],
      ["mutant-1", "survived"],
      ["mutant-2", "survived"],
      ["mutant-3", "ignored"],
    ]);
    expect(tested).toEqual(["mutant-1", "mutant-2"]);
    expect(ctx.counts).toEqual({ ignored: 1, killed: 1, survived: 2 });
    expect(lines).toHaveLength(3);
    expectIncludesAll(lines.join("\n"), ["last survived", "last ignored"]);
    expect(opts.originals.size).toBe(0);
  });

  it("skips every gate and test when every mutant is a confirmed equivalent", async () => {
    const opts = options({
      ignoreList: {
        entries: [],
        keys: new Set(
          plan.mutants.map((mutant) => mutantKey(plan.file, mutant)),
        ),
      },
    });
    const ctx = context();
    let staticCalls = 0;
    const deps = dependencies({
      evaluateStatic: () => {
        staticCalls += 1;
        return Promise.resolve([]);
      },
    });

    await runFileMutants(plan, opts, ctx, deps);

    expect(staticCalls).toBe(0);
    expect(opts.results.map(({ status }) => status)).toEqual(
      plan.mutants.map(() => "ignored"),
    );
    expect(ctx.counts).toEqual({ ignored: 4, killed: 0, survived: 0 });
    expect(opts.originals.size).toBe(0);
  });

  it("gives every static survivor to the tests, however long the gates took", async () => {
    // A gate's duration never decides a mutant: every mutant that cleared the
    // gates reaches the tests, whatever the gates' timings say.
    const opts = options();
    const tested: string[] = [];
    const deps = dependencies({
      evaluateStatic: () =>
        Promise.resolve(
          mutants.map((mutant) => staticResult(mutant, "survived", 10_000)),
        ),
      evaluateTests: (_plan, mutant) => {
        tested.push(mutant.anchor);
        return Promise.resolve({
          detectedBy: null,
          status: "survived",
          timings: [],
        });
      },
    });

    await runFileMutants(plan, opts, context(), deps);

    expect(tested).toEqual(mutants.map((mutant) => mutant.anchor));
    expect(opts.results.map(({ status }) => status)).toEqual(
      mutants.map(() => "survived"),
    );
  });

  /** An unconfirmed entry suppresses nothing: its mutant surfaces as the
   * survivor it is, so the gate reports a real score until the proof is
   * re-derived or the entry deleted. */
  it("reports a survivor whose entry is unconfirmed instead of ignoring it", async () => {
    const key = mutantKey(plan.file, mutants[0]!);
    const opts = options({
      ignoreList: {
        entries: [{ key, sourcePath: "source.ts", stamp: "audited:041pxgm" }],
        keys: new Set([key]),
      },
    });
    const deps = withStaticSurvivor({
      evaluateTests: () =>
        Promise.resolve({
          detectedBy: null,
          status: "survived",
          timings: [],
        }),
    });

    await runFileMutants(
      plan,
      opts,
      context({ unconfirmedKeys: new Set([key]) }),
      deps,
    );

    expect(opts.results.map(({ status }) => status)).toEqual(["survived"]);
  });

  it("stops before test evaluation when the run is aborted", async () => {
    const opts = options({ isAborted: () => true });
    const deps = withStaticSurvivor();

    await expectNoResult(opts, deps);
  });

  it("drops a test result when the run aborts during evaluation", async () => {
    let aborted = false;
    const opts = options({ isAborted: () => aborted });
    const deps = withStaticSurvivor({
      evaluateTests: () => {
        aborted = true;
        return Promise.resolve({
          detectedBy: null,
          status: "survived",
          timings: [],
        });
      },
    });

    await expectNoResult(opts, deps);
  });

  it("returns a frozen test batch as the run's named cause and stops before later mutants", async () => {
    const opts = options();
    const ctx = context();
    const calls = stateCell(0);
    const deps = dependencies({
      evaluateStatic: () =>
        Promise.resolve([
          staticResult(mutants[0]!, "survived"),
          staticResult(mutants[1]!, "survived"),
        ]),
      evaluateTests: () => {
        calls.update((count) => count + 1);
        return Promise.resolve({
          detectedBy: null,
          frozen: {
            batch: ["test/source.test.ts"],
            durationMs: 90_000,
            limitMs: 60_000,
          },
          status: "cancelled",
          timings: [],
        });
      },
    });

    const stopCause = await runFileMutants(plan, opts, ctx, deps);

    expect(stopCause).toEqual({
      frozen: {
        batch: ["test/source.test.ts"],
        durationMs: 90_000,
        file: "/work/source.ts",
        limitMs: 60_000,
        mutant: mutants[0],
      },
      kind: "frozen",
    });
    expect(calls.get()).toBe(1);
    // A frozen batch gives no verdict, so it never becomes a scored result.
    expect(opts.results).toEqual([]);
  });

  it("cleans source tracking when static evaluation fails", async () => {
    const opts = options();
    const deps = dependencies({
      evaluateStatic: () => Promise.reject(new Error("static worker failed")),
    });

    await expect(runFileMutants(plan, opts, context(), deps)).rejects.toThrow(
      "static worker failed",
    );
    expect(opts.originals.size).toBe(0);
  });

  it("cleans source tracking when test evaluation fails", async () => {
    const opts = options();
    const deps = withStaticSurvivor({
      evaluateTests: () => Promise.reject(new Error("test runner failed")),
    });

    await expect(runFileMutants(plan, opts, context(), deps)).rejects.toThrow(
      "test runner failed",
    );
    expect(opts.originals.size).toBe(0);
  });

  it("forwards spec files with the shared baseline cell and stops before later mutants on baseline failure", async () => {
    const opts = options({ specTestFiles: ["specs/example.feature"] });
    const ctx = context();
    const calls = stateCell(0);
    const failure: BaselineFailure = {
      message: "Unmutated specs/example.feature failed.",
      output: "scenario failed",
    };
    const deps = dependencies({
      evaluateStatic: () =>
        Promise.resolve([
          staticResult(mutants[0]!, "survived"),
          staticResult(mutants[1]!, "survived"),
        ]),
      evaluateTests: (_plan, _mutant, _run, broad) => {
        calls.update((count) => count + 1);
        expect(broad).toEqual({
          integrationTestFiles: opts.integrationTestFiles,
          specs: {
            baselineLimit: ctx.specBaselineLimit,
            files: ["specs/example.feature"],
          },
        });
        return Promise.resolve({
          baselineFailure: failure,
          detectedBy: null,
          status: "cancelled",
          timings: [],
        });
      },
    });

    const stopCause = await runFileMutants(plan, opts, ctx, deps);

    expect(stopCause).toEqual({ failure, kind: "baseline" });
    expect(calls.get()).toBe(1);
    expect(opts.results).toEqual([]);
  });
});

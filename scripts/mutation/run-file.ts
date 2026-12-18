import type { StateCell } from "#scripts/fp.ts";
import { dim, green, red } from "#scripts/precommit/colors.ts";
import { write } from "#scripts/precommit/write.ts";
import { projectRoot } from "#scripts/project-root.ts";
import type { BaselineFailure } from "./baseline.ts";
import {
  type BroadTestSuites,
  evaluateMutantTests,
  type FileMutationPlan,
  type MutantEvaluation,
} from "./evaluate.ts";
import { type StaticGate, type TestRunConfig, testEnv } from "./execution.ts";
import { type IgnoreList, splitSuppressedMutants } from "./ignore.ts";
import { planFor, type TimedTest } from "./plan.ts";
import { evaluateStaticMutants, type StaticEvaluation } from "./static.ts";
import {
  type FrozenLoop,
  formatProgressLine,
  type MutantResult,
  type Status,
} from "./summary.ts";

const PROGRESS_INTERVAL = 10;

interface FileRunDeps {
  evaluateStatic: typeof evaluateStaticMutants;
  evaluateTests: typeof evaluateMutantTests;
}

const realDeps: FileRunDeps = {
  evaluateStatic: evaluateStaticMutants,
  evaluateTests: evaluateMutantTests,
};

const withTrackedOriginal = async <T>(
  opts: FileRunOptions,
  plan: FileMutationPlan,
  run: () => Promise<T>,
): Promise<T> => {
  // single-assignment-ignore: tracks original file content for signal restore
  opts.originals.set(plan.file, plan.original);
  try {
    return await run();
  } finally {
    // single-assignment-ignore: clears tracked original after file restores
    opts.originals.delete(plan.file);
  }
};

export interface FileRunOptions {
  abortSignal: AbortSignal;
  batchJobs: number;
  ignoreList: IgnoreList;
  integrationTestFiles: string[];
  isAborted(): boolean;
  originals: Map<string, string>;
  results: MutantResult[];
  specTestFiles: string[];
  staticJobs: number;
  staticWorkerParent: string;
  testFiles: string[];
}

export interface MutantLoopContext {
  counts: Record<Status, number>;
  gates: StaticGate[];
  /** Cached per-mutant limit for Cucumber Features once baselined on demand. */
  specBaselineLimit: StateCell<number | null>;
  /** Every test file's own baseline time: the source of each mutant's plan. */
  timings: readonly TimedTest[];
  totalMutants: number;
  /** Entries whose proof predates the file's current text: they suppress
   * nothing, so their mutants surface as the survivors they are. */
  unconfirmedKeys: Set<string>;
}

export type FileStopCause =
  | { failure: BaselineFailure; kind: "baseline" }
  | { frozen: FrozenLoop; kind: "frozen" };

const runTestsForStaticSurvivor = async (
  plan: FileMutationPlan,
  staticResult: StaticEvaluation,
  run: TestRunConfig,
  opts: FileRunOptions,
  ctx: MutantLoopContext,
  deps: FileRunDeps,
): Promise<MutantEvaluation> => {
  if (staticResult.status !== "survived") return staticResult;
  const [firstSpec, ...restSpecs] = opts.specTestFiles;
  const broad: BroadTestSuites = {
    integrationTestFiles: opts.integrationTestFiles,
    ...(firstSpec === undefined
      ? {}
      : {
          specs: {
            baselineLimit: ctx.specBaselineLimit,
            files: [firstSpec, ...restSpecs] as const,
          },
        }),
  };
  // The tests run to completion. Whatever they say is the mutant's verdict; a
  // clock could only ever invent one they never gave.
  return withTrackedOriginal(opts, plan, () =>
    deps.evaluateTests(
      plan,
      staticResult.mutant,
      run,
      broad,
      opts.abortSignal,
      staticResult.timings,
    ),
  );
};

const statusGlyph = (status: Status): string =>
  status === "killed" ? green(".") : status === "ignored" ? dim("i") : red("S");

const reportProgress = (
  last: MutantResult,
  counts: Record<Status, number>,
  completed: number,
  total: number,
): void => {
  if (
    completed % PROGRESS_INTERVAL !== 0 &&
    completed !== total &&
    last.status === "killed"
  ) {
    return;
  }
  write("\n");
  console.log(
    formatProgressLine({
      completed,
      ignored: counts.ignored,
      killed: counts.killed,
      last,
      survived: counts.survived,
      total,
    }),
  );
};

const recordMutantResult = (
  result: MutantResult,
  opts: FileRunOptions,
  counts: Record<Status, number>,
  totalMutants: number,
): void => {
  // single-assignment-ignore: appends result to caller-owned results array
  opts.results.push(result);
  // single-assignment-ignore: increments caller-owned status counter in place
  counts[result.status] += 1;
  write(statusGlyph(result.status));
  reportProgress(result, counts, opts.results.length, totalMutants);
};

const stopCauseOf = (
  evaluation: MutantEvaluation,
  file: string,
  mutant: FileMutationPlan["mutants"][number],
): FileStopCause | null => {
  if (evaluation.baselineFailure !== undefined) {
    return { failure: evaluation.baselineFailure, kind: "baseline" };
  }
  if (evaluation.frozen !== undefined) {
    return { frozen: { ...evaluation.frozen, file, mutant }, kind: "frozen" };
  }
  return null;
};

export const runFileMutants = async (
  plan: FileMutationPlan,
  opts: FileRunOptions,
  ctx: MutantLoopContext,
  deps: FileRunDeps = realDeps,
): Promise<FileStopCause | null> => {
  const { counts, gates, timings, totalMutants } = ctx;
  const run: TestRunConfig = {
    batchJobs: opts.batchJobs,
    env: testEnv(),
    limitMs: null,
    plan: (testFiles) => planFor(testFiles, timings),
    testFiles: opts.testFiles,
  };
  // A confirmed equivalent needs no gate and no test: its proof says no input
  // can tell it from the original. The audit can still disprove the entry.
  const { active, suppressed } = splitSuppressedMutants(
    plan.mutants,
    opts.ignoreList,
    ctx.unconfirmedKeys,
    plan.file,
  );
  const staticResults =
    active.length === 0
      ? []
      : await withTrackedOriginal(opts, plan, () =>
          deps.evaluateStatic({ ...plan, mutants: active }, gates, {
            abortSignal: opts.abortSignal,
            jobs: opts.staticJobs,
            root: projectRoot,
            workerParent: opts.staticWorkerParent,
          }),
        );
  const staticByMutant = new Map(
    staticResults.map((result) => [result.mutant, result]),
  );
  for (const mutant of plan.mutants) {
    if (opts.isAborted()) return null;
    if (suppressed.includes(mutant)) {
      recordMutantResult(
        {
          detectedBy: null,
          file: plan.file,
          mutant,
          status: "ignored",
          timings: [],
        },
        opts,
        counts,
        totalMutants,
      );
      continue;
    }
    const staticResult = staticByMutant.get(mutant);
    // No gate result means the run stopped before this mutant's gates finished.
    if (staticResult === undefined) return null;
    const evaluation = await runTestsForStaticSurvivor(
      plan,
      staticResult,
      run,
      opts,
      ctx,
      deps,
    );
    const stopCause = stopCauseOf(evaluation, plan.file, mutant);
    if (stopCause !== null) return stopCause;
    if (opts.isAborted() || evaluation.status === "cancelled") return null;
    recordMutantResult(
      {
        detectedBy: evaluation.detectedBy,
        file: plan.file,
        mutant,
        status: evaluation.status,
        timings: evaluation.timings,
      },
      opts,
      counts,
      totalMutants,
    );
  }
  return null;
};

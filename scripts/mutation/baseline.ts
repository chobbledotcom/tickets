/**
 * The unmutated baseline: time every selected test file, then check that each
 * plan's grouped runs pass together.
 *
 * A test that fails on the unmutated code would "kill" every mutant and prove
 * nothing. So the run stops here, before any mutant is tested.
 */

import { compact, mapSequential, unique, uniqueBy } from "#fp";
import { dim, red } from "#scripts/precommit/colors.ts";
import { mapConcurrent } from "#shared/concurrency.ts";
import type { TestRunConfig, TestRunResult } from "./execution.ts";
import {
  type PlannedRun,
  planFor,
  quickestFirst,
  runName,
  type TimedTest,
  timeLimit,
} from "./plan.ts";

/** How long one file or Feature suite may take in the baseline. A batch that
 *  needs longer on its own is stuck, not slow. */
const BASELINE_FILE_LIMIT_MS = 600_000;

/** Run one test batch. The caller supplies the signal the run can abort. */
export interface BaselineDeps {
  runTest(config: TestRunConfig, signal: AbortSignal): Promise<TestRunResult>;
}

interface BaselineOptions {
  batchJobs: number;
  env: Record<string, string>;
  signal: AbortSignal;
}

/** Why the baseline did not pass. `output` is the child's own text. */
export interface BaselineFailure {
  message: string;
  output?: string;
}

/** Every test file with the time it took on its own. */
interface TimedBaseline {
  durationMs: number;
  timings: TimedTest[];
}

type BaselineMeasurement =
  | { failure: BaselineFailure; status: "failed" }
  | { result: TimedBaseline; status: "passed" };

export type SpecBaselineOutcome =
  | { failure: BaselineFailure; status: "failed" }
  | { limitMs: number; ms: number; status: "passed" }
  | { status: "cancelled" };

/** Why a test run did not pass, or null when it did. */
const failureOf = (
  result: TestRunResult,
  what: string,
): BaselineFailure | null => {
  if (result.outcome === "passed") return null;
  if (result.frozen !== undefined) {
    return {
      message: `${what} ran past its ${result.frozen.limitMs}ms limit.`,
    };
  }
  if (result.failure !== undefined) {
    return { message: `${what} failed.`, output: result.failure.output };
  }
  return { message: `${what} was cancelled before it passed.` };
};

const runSingleBaselineBatch = async (
  testFiles: readonly string[],
  options: Pick<BaselineOptions, "env" | "signal">,
  deps: BaselineDeps,
): Promise<{ ms: number; result: TestRunResult }> => {
  const startedAt = performance.now();
  const result = await deps.runTest(
    {
      batchJobs: 1,
      env: options.env,
      limitMs: BASELINE_FILE_LIMIT_MS,
      testFiles: [...testFiles],
    },
    options.signal,
  );
  return { ms: performance.now() - startedAt, result };
};

/**
 * Run every file on the unchanged code, each in a fresh `deno test` process,
 * and time each. `batchJobs` files run at once. One failed file stops the run
 * with its own output.
 */
const timeTestFiles = async (
  files: readonly string[],
  options: BaselineOptions,
  deps: BaselineDeps,
): Promise<BaselineMeasurement> => {
  const startedAt = performance.now();
  const jobs = Math.min(
    Math.max(1, options.batchJobs),
    Math.max(1, files.length),
  );
  const outcomes = await mapConcurrent(jobs, async (file: string) => {
    const { ms, result } = await runSingleBaselineBatch([file], options, deps);
    return {
      failure: failureOf(result, `Unmutated ${file}`),
      file,
      ms,
    };
  })(files);
  const failed = outcomes.find((outcome) => outcome.failure !== null);
  if (failed?.failure) return { failure: failed.failure, status: "failed" };
  return {
    result: {
      durationMs: performance.now() - startedAt,
      timings: outcomes.map(({ file, ms }) => ({ file, ms })),
    },
    status: "passed",
  };
};

/**
 * Check each plan's grouped runs on the unchanged code. A file passed on its
 * own; this proves the fast files also pass together, so a later failure in
 * that run can only come from the mutant.
 */
const verifyGroupedRuns = async (
  testSets: readonly (readonly string[])[],
  timings: readonly TimedTest[],
  options: BaselineOptions,
  deps: BaselineDeps,
): Promise<BaselineFailure[]> => {
  const runs = uniqueBy((run: PlannedRun) => run.files.toSorted().join("\n"))(
    testSets
      .flatMap((testFiles) => planFor(testFiles, timings))
      .filter((run) => run.files.length >= 2),
  );
  const outcomes = await mapSequential(async (run: PlannedRun) => {
    const result = await deps.runTest(
      {
        batchJobs: options.batchJobs,
        env: options.env,
        limitMs: timeLimit(run),
        testFiles: [...run.files],
      },
      options.signal,
    );
    return failureOf(result, `Unmutated run of ${runName(run.files)} together`);
  })(runs);
  return compact(outcomes);
};

/**
 * Run the Cucumber Feature suite once on the unchanged code as a single batch
 * and derive its per-mutant time limit.
 *
 * Every `run-specs.ts` invocation loads all Cucumber support and step files,
 * so timing Features one by one multiplies startup cost by the Feature count.
 * Running them together pays startup once and verifies every scenario passes
 * before any mutant is judged by them.
 */
export const measureSpecBaseline = async (
  specFiles: readonly [string, ...string[]],
  options: Pick<EstablishBaselineConfig, "env" | "signal">,
  deps: BaselineDeps,
): Promise<SpecBaselineOutcome> => {
  const { ms, result } = await runSingleBaselineBatch(specFiles, options, deps);
  if (
    options.signal.aborted ||
    (result.outcome === "cancelled" && result.frozen === undefined)
  ) {
    return { status: "cancelled" };
  }
  const label =
    specFiles.length === 1
      ? `Unmutated ${specFiles[0]}`
      : `Unmutated run of ${specFiles.length} Cucumber Feature(s)`;
  const failure = failureOf(result, label);
  if (failure !== null) return { failure, status: "failed" };
  return {
    limitMs: timeLimit({ files: specFiles, ms }),
    ms,
    status: "passed",
  };
};

export type BaselineOutcome =
  | { code: number; status: "stopped" }
  | { status: "passed"; timings: TimedTest[] };

export interface EstablishBaselineConfig {
  batchJobs: number;
  directTestSets: readonly (readonly string[])[];
  env: Record<string, string>;
  integrationTestFiles: readonly string[];
  signal: AbortSignal;
  specTestFiles: readonly string[];
  unfinishedExit(): number | null;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

const logBaselineSummary = (
  timings: readonly TimedTest[],
  durationMs: number,
  testSets: readonly (readonly string[])[],
  batchJobs: number,
): void => {
  for (const test of timings.toSorted(quickestFirst)) {
    console.log(dim(`  ${seconds(test.ms).padStart(8)}  ${test.file}`));
  }
  const runs = Math.max(
    1,
    ...testSets.map((files) => planFor(files, timings).length),
  );
  console.log(dim(`Baseline passed in ${Math.round(durationMs)}ms.`));
  console.log(dim(`${runs} run(s) per mutant at most, cheapest first.`));
  console.log(dim(`Using up to ${batchJobs} concurrent test batch(es).`));
};

/**
 * Run the baseline (unmutated) Deno tests. Returns a stop code when the run
 * must end here (the guard stopped it, an interrupt, or a non-green baseline),
 * or every Deno test file's own timing when mutation can proceed.
 *
 * Cucumber Features are baselined on demand the first time a mutant survives
 * the earlier stages.
 */
export const establishBaseline = async (
  config: EstablishBaselineConfig,
  deps: BaselineDeps,
): Promise<BaselineOutcome> => {
  const {
    batchJobs,
    directTestSets,
    env,
    integrationTestFiles,
    signal,
    specTestFiles,
    unfinishedExit,
  } = config;
  const denoTestFiles = unique([
    ...integrationTestFiles,
    ...directTestSets.flat(),
  ]);
  if (specTestFiles.length > 0) {
    console.log(
      dim(
        `${specTestFiles.length} Cucumber Feature(s) will be baselined on demand if a mutant reaches them.`,
      ),
    );
  }
  if (denoTestFiles.length === 0) return { status: "passed", timings: [] };
  const options: BaselineOptions = { batchJobs, env, signal };
  console.log(dim("Running baseline (unmutated) tests, one file at a time…"));
  const measured = await timeTestFiles(denoTestFiles, options, deps);
  // The guard can fire here too, and a run it stopped is a failure to report
  // rather than an operator changing their mind. Nothing else can cancel a
  // baseline, so the message below only ever reports tests that really failed.
  const stopped = unfinishedExit();
  if (stopped !== null) return { code: stopped, status: "stopped" };
  if (measured.status === "failed") {
    reportBaselineFailures([measured.failure]);
    return { code: 1, status: "stopped" };
  }
  const testSets = [integrationTestFiles, ...directTestSets].filter(
    (files) => files.length > 0,
  );
  const groupFailures = await verifyGroupedRuns(
    testSets,
    measured.result.timings,
    options,
    deps,
  );
  const stoppedAfterGroups = unfinishedExit();
  if (stoppedAfterGroups !== null) {
    return { code: stoppedAfterGroups, status: "stopped" };
  }
  if (groupFailures.length > 0) {
    reportBaselineFailures(groupFailures);
    return { code: 1, status: "stopped" };
  }
  logBaselineSummary(
    measured.result.timings,
    measured.result.durationMs,
    testSets,
    batchJobs,
  );
  return { status: "passed", timings: measured.result.timings };
};

/** Print why the baseline stopped, and what to do about it. */
export const reportBaselineFailures = (
  failures: readonly BaselineFailure[],
): void => {
  for (const failure of failures) {
    console.error(dim(`\n${failure.message}`));
    if (failure.output !== undefined && failure.output.trim() !== "") {
      console.error(dim(failure.output));
    }
  }
  console.error(red("\nBaseline tests did not pass."));
  console.error(
    "Mutation testing needs a green baseline. Fix the tests, or add --harness",
  );
  console.error(
    "if these tests import the app / Stripe and need stripe-mock + built assets.",
  );
};

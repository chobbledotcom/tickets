import { compact, lazyRef, partition } from "#fp";
import { throwCollectedErrors } from "#scripts/cleanup.ts";
import { commandExitCode } from "#scripts/deno-command.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { isFeaturePath } from "#scripts/specs/paths.ts";
import { stripeMockEnv, stripeMockPortFromEnv } from "#scripts/stripe-mock.ts";
import { TEST_STATE_DIR_ENV } from "#test-utils/test-state-env.ts";
import { batchTestFiles } from "./batch.ts";
import { denoExitCode, denoExitDetail, envWith } from "./child-process.ts";
import { planIsolateEntries } from "./isolate-entry.ts";
import type { PlannedRun } from "./plan.ts";
import type { EvaluationStatus, FrozenTestRun } from "./summary.ts";

export type Outcome = "cancelled" | "failed" | "passed";

export interface StaticGate {
  exit(file: string, workspace: string, signal: AbortSignal): Promise<number>;
  label: string;
  phase: "lint" | "type-check";
  remedy: string[];
}

export interface TestRunConfig {
  batchJobs: number;
  env: Record<string, string>;
  /** Longest one test batch may run, or null to leave it unbounded. A run with
   *  a plan sets each planned run's own limit instead. */
  limitMs: number | null;
  /** The baseline's runs for a test set, quickest first. Without it, one run
   *  holds every file and `limitMs` applies. */
  plan?: (testFiles: readonly string[]) => readonly PlannedRun[];
  testFiles: string[];
}

/** One `deno test` batch: its exit code and captured output. */
export interface BatchRunResult {
  code: number;
  output: string;
}

/** The batch that failed a run, kept so the caller can say which one and
 *  what it printed. */
export interface BatchFailure {
  batch: string[];
  output: string;
}

export interface TestRunResult {
  durationMs: number;
  failure?: BatchFailure;
  /** Set when a batch outlived `limitMs`. The outcome is then cancelled: the
   *  tests gave no verdict, so nothing is scored. */
  frozen?: FrozenTestRun;
  outcome: Outcome;
}

export type TestBatchRunner = (
  batch: string[],
  signal: AbortSignal,
  env: Record<string, string>,
) => Promise<BatchRunResult>;

/** The environment a mutation run's child test process inherits. The stripe-mock
 * port is a parameter rather than a read of this process's own environment, so
 * a caller can say which one without changing it for everyone else. */
export const testEnv = (
  port = stripeMockPortFromEnv(),
): Record<string, string> => envWith(stripeMockEnv(port));

export const mutantTestEnv = (
  baseEnv: Record<string, string>,
  rebuildTestState: boolean,
): Record<string, string> => {
  if (!rebuildTestState) return { ...baseEnv };
  const { [TEST_STATE_DIR_ENV]: _stateDir, ...rest } = baseEnv;
  return rest;
};

export interface StaticGateDeps {
  commandExit(command: string, options: Deno.CommandOptions): Promise<number>;
  denoExit(args: string[], options: Deno.CommandOptions): Promise<number>;
}

const realGateDeps: StaticGateDeps = {
  commandExit: commandExitCode,
  denoExit: denoExitCode,
};

const staticGate = (
  phase: StaticGate["phase"],
  remedy: string[],
  run: (file: string, options: Deno.CommandOptions) => Promise<number>,
): StaticGate => ({
  exit: (file, workspace, signal) =>
    run(file, { cwd: workspace, signal, stderr: "null", stdout: "null" }),
  label: phase,
  phase,
  remedy,
});

export const createStaticGates = (
  deps: StaticGateDeps = realGateDeps,
): StaticGate[] => [
  // Biome runs one-shot, not through `--use-server`: with Biome 2.4.16, 20 warm
  // one-file runs had a 17.3 ms median alone and 51.2 ms through the server.
  // Keep it so unless a new benchmark says otherwise.
  staticGate(
    "lint",
    [
      "The mutation lint gate needs a lint-clean target and a working Biome.",
      "Run `deno task lint` and fix any errors, then retry.",
    ],
    (file, options) =>
      deps.commandExit("biome", {
        args: ["lint", "--error-on-warnings", "--no-errors-on-unmatched", file],
        ...options,
      }),
  ),
  // Catches a mutant that turns valid code into a type error, such as `+ → *`
  // on a string concatenation, or any change that breaks a parameter or return
  // type.
  staticGate(
    "type-check",
    [
      "The mutation type-check gate needs a type-clean target and working Deno.",
      "Run `deno task typecheck` and fix any errors, then retry.",
    ],
    (file, options) => deps.denoExit(["check", file], options),
  ),
];

const runTestBatch: TestBatchRunner = async (batch, signal, env) => {
  const [features, direct] = partition(isFeaturePath)(batch);
  const options = {
    cwd: projectRoot,
    env,
    signal,
  } as const;
  const emptyOutput = (): BatchRunResult => ({ code: 0, output: "" });
  if (direct.length > 0) {
    const entries = await planIsolateEntries(direct);
    try {
      const result = await denoExitDetail(
        [
          "test",
          "--no-check",
          "--fail-fast",
          "--allow-all",
          "--parallel",
          "--preload",
          "./test/test-utils/preload.ts",
          "--v8-flags=--expose-gc",
          ...entries.runArgs,
        ],
        options,
      );
      if (result.code !== 0) return result;
    } finally {
      await entries.cleanup();
    }
  }
  return features.length === 0
    ? emptyOutput()
    : await denoExitDetail(
        [
          "run",
          "--v8-flags=--expose-gc",
          "-A",
          "./scripts/run-specs.ts",
          ...features,
        ],
        options,
      );
};

export interface TestExecutionDeps {
  runBatch: TestBatchRunner;
}

const realTestDeps: TestExecutionDeps = { runBatch: runTestBatch };

type WorkerOutcome =
  | { outcome: "cancelled" }
  | { failure: BatchFailure; outcome: "failed" }
  | { outcome: "passed" };

interface BatchRunContext {
  controller: AbortController;
  deps: TestExecutionDeps;
  env: Record<string, string>;
  /** First batch that outlived the limit, kept so the run can name the cause. */
  getFrozen(): FrozenTestRun | null;
  limitMs: number | null;
  setFrozen(frozen: FrozenTestRun): void;
  signal: AbortSignal;
}

const runOneBatch = async (
  batch: string[],
  {
    controller,
    deps,
    env,
    getFrozen,
    limitMs,
    setFrozen,
    signal,
  }: BatchRunContext,
): Promise<WorkerOutcome | null> => {
  const startedAt = performance.now();
  // The batch clock compares this batch with the run's baseline. It can only
  // stop the run and name the cause; it never gives a mutant a verdict.
  const timer =
    limitMs === null
      ? undefined
      : setTimeout(() => {
          setFrozen({
            batch,
            durationMs: performance.now() - startedAt,
            limitMs,
          });
          controller.abort();
        }, limitMs);
  const wasCancelled = (): boolean => getFrozen() !== null || signal.aborted;
  try {
    const result = await deps
      .runBatch(batch, controller.signal, env)
      .finally(() => clearTimeout(timer));
    // An aborted run terminated this child, so its exit status says nothing
    // about the tests; report the cancellation, never a bogus failure.
    if (wasCancelled()) return { outcome: "cancelled" };
    if (result.code === 0 || controller.signal.aborted) return null;
    controller.abort();
    return {
      failure: { batch, output: result.output },
      outcome: "failed",
    };
  } catch (error) {
    if (wasCancelled()) return { outcome: "cancelled" };
    if (controller.signal.aborted) return null;
    controller.abort();
    throw error;
  }
};

const runBatchWorker = async (
  queue: IterableIterator<string[]>,
  context: BatchRunContext,
): Promise<WorkerOutcome | null> => {
  const { controller, signal } = context;
  while (!controller.signal.aborted) {
    const next = queue.next();
    if (next.done) return null;
    const outcome = await runOneBatch(next.value, context);
    if (outcome) return outcome;
  }
  if (signal.aborted) return { outcome: "cancelled" };
  return null;
};

/** What the run's batches add up to. A frozen batch outranks any exit status:
 *  the batches stopped beside it were killed by the limit, so their codes say
 *  nothing about the tests. */
const batchOutcome = (
  outcomes: (WorkerOutcome | null)[],
  frozen: FrozenTestRun | null,
): WorkerOutcome => {
  if (frozen !== null) return { outcome: "cancelled" };
  const entries = compact(outcomes);
  const failed = entries.find((entry) => entry.outcome === "failed");
  if (failed !== undefined) return failed;
  return entries.some((entry) => entry.outcome === "cancelled")
    ? { outcome: "cancelled" }
    : { outcome: "passed" };
};

/** Wait for every promise to settle, then raise every rejection collected. */
export const waitForAll = async <T>(work: Promise<T>[]): Promise<T[]> => {
  const settled = await Promise.allSettled(work);
  const errors = settled.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  const values = settled.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  throwCollectedErrors(errors);
  return values;
};

export const runTests = async (
  { batchJobs, env, limitMs, testFiles }: TestRunConfig,
  signal: AbortSignal,
  deps: TestExecutionDeps = realTestDeps,
): Promise<TestRunResult> => {
  const controller = new AbortController();
  const forwardAbort = (): void => controller.abort(signal.reason);
  if (signal.aborted) forwardAbort();
  else signal.addEventListener("abort", forwardAbort, { once: true });
  const startedAt = performance.now();
  try {
    const [features, direct] = partition(isFeaturePath)(testFiles);
    const batches = batchTestFiles(direct);
    const queue = batches.values();
    const [getFrozen, setFrozen] = lazyRef<FrozenTestRun | null>(() => null);
    const context: BatchRunContext = {
      controller,
      deps,
      env,
      getFrozen,
      limitMs,
      setFrozen,
      signal,
    };
    const jobs = Math.min(Math.max(1, batchJobs), Math.max(1, batches.length));
    const outcomes = await waitForAll(
      Array.from({ length: jobs }, () => runBatchWorker(queue, context)),
    );
    const directResult = batchOutcome(outcomes, getFrozen());
    const finalResult =
      directResult.outcome === "passed" && features.length > 0
        ? ((await runOneBatch(features, context)) ?? {
            outcome: "passed" as const,
          })
        : directResult;
    const durationMs = performance.now() - startedAt;
    const frozen = getFrozen();
    return {
      durationMs,
      ...(finalResult.outcome === "failed"
        ? { failure: finalResult.failure }
        : {}),
      ...(frozen === null ? {} : { frozen }),
      outcome: finalResult.outcome,
    };
  } finally {
    signal.removeEventListener("abort", forwardAbort);
  }
};

/* jscpd:ignore-start -- three-way enum ternary coincidence */
export const toStatus = (outcome: Outcome): EvaluationStatus =>
  outcome === "passed"
    ? "survived"
    : outcome === "failed"
      ? "killed"
      : "cancelled";
/* jscpd:ignore-end */

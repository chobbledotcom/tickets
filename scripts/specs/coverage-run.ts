/**
 * Parallel Cucumber runner that collects V8 coverage across Deno subprocess
 * workers.
 *
 * `@cucumber/cucumber`'s built-in `parallel` option uses `node:worker_threads`
 * and terminates workers on exit, which drops V8 coverage in Deno. Running each
 * shard in its own `deno run --coverage=...` subprocess (with `parallel: 0`
 * inside each worker and natural process exit) preserves full coverage while
 * keeping parallel wall-clock speed.
 */

import { join } from "node:path";
import * as v from "valibot";
import { withTempDirectory } from "#scripts/cleanup.ts";
import { COVERAGE_OUTPUT_DIR } from "#scripts/coverage-output.ts";
import { denoCommand } from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { readParsedJson, writeJsonFile } from "#scripts/read-json.ts";
import { shardRoundRobin } from "#scripts/test-groups.ts";
import { stringRecordSchema } from "#shared/validation/stored-json.ts";
import {
  mergeWorkerSummaries,
  summarizeWorkerMessages,
  type WorkerMessageSummary,
} from "./messages.ts";
import { shouldCheckUnusedSteps } from "./options.ts";
import {
  DEFAULT_SPEC_ENVIRONMENT,
  prepareSpecSelection,
  type RunSpecsOptions,
  runSpecBatch,
  type SpecRunEnvironment,
  type SpecRunSummary,
} from "./run.ts";

const WORKER_SCRIPT = "scripts/specs/coverage-worker.ts";

const stringList = v.array(v.string());

const SpecCoverageJobSchema = v.object({
  env: v.optional(stringRecordSchema),
  paths: stringList,
  reportDir: v.string(),
  reports: v.boolean(),
  summaryPath: v.string(),
  support: stringList,
});

const WorkerMessageSummarySchema = v.object({
  definedSteps: stringList,
  failures: stringList,
  issues: stringList,
  resultSuccess: v.boolean(),
  startedCases: v.number(),
  usedSteps: stringList,
});

export interface SpecCoverageControls {
  coverageDir?: string;
  runWorker?: (
    jobPath: string,
    coverageDir: string,
  ) => Promise<{ code: number; success: boolean }>;
  workers?: number;
}

interface WorkerRunContext {
  coverageDir: string;
  environment: SpecRunEnvironment;
  jobDir: string;
  reports: boolean;
  runWorker: NonNullable<SpecCoverageControls["runWorker"]>;
  workerCount: number;
}

/** Run one Cucumber worker batch described by `jobPath` and write its summary. */
export const runSpecWorkerFromFile = async (jobPath: string): Promise<void> => {
  const job = await readParsedJson(jobPath, SpecCoverageJobSchema);
  const environment: SpecRunEnvironment = {
    ...(job.env === undefined ? {} : { env: job.env }),
    reportDir: job.reportDir,
    support: job.support,
  };
  const { messages, success } = await runSpecBatch(
    { paths: job.paths, reports: job.reports, tags: "" },
    environment,
  );
  await writeJsonFile(
    job.summaryPath,
    summarizeWorkerMessages(messages, success),
  );
};

const workerProcessEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(Deno.env.toObject()).filter(
      ([key]) => key !== "DENO_COVERAGE_DIR",
    ),
  );

const spawnCoverageWorker = async (
  jobPath: string,
  workerCoverageDir: string,
): Promise<{ code: number; success: boolean }> => {
  const result = await denoCommand(
    [
      "run",
      `--coverage=${workerCoverageDir}`,
      "--v8-flags=--expose-gc",
      "-A",
      WORKER_SCRIPT,
      jobPath,
    ],
    {
      cwd: projectRoot,
      env: workerProcessEnv(),
      stderr: "inherit",
      stdout: "inherit",
    },
  ).output();
  return { code: result.code, success: result.success };
};

const runWorkerJob = async (
  index: number,
  shard: string[],
  context: WorkerRunContext,
): Promise<WorkerMessageSummary> => {
  const jobPath = join(context.jobDir, `job-${index}.json`);
  const summaryPath = join(context.jobDir, `summary-${index}.json`);
  const reportDir =
    context.workerCount === 1
      ? context.environment.reportDir
      : join(context.environment.reportDir, `worker-${index}`);
  await writeJsonFile(jobPath, {
    ...(context.environment.env === undefined
      ? {}
      : { env: context.environment.env }),
    paths: shard,
    reportDir,
    reports: context.reports,
    summaryPath,
    support: context.environment.support,
  });
  const outcome = await context.runWorker(
    jobPath,
    join(context.coverageDir, `specs-${index}`),
  );
  if (!outcome.success) {
    throw new Error(
      `Spec coverage worker ${index} exited with code ${outcome.code}`,
    );
  }
  return await readParsedJson(summaryPath, WorkerMessageSummarySchema);
};

/**
 * Run selected Cucumber scenarios across parallel Deno subprocesses, writing
 * V8 coverage profiles into `<coverageDir>/specs-<i>`. Callers own clearing
 * stale coverage output before starting a fresh run; this function appends so
 * it can merge with direct `deno test` coverage.
 */
export const runSpecsWithCoverage = async (
  options: RunSpecsOptions,
  environment: SpecRunEnvironment = DEFAULT_SPEC_ENVIRONMENT,
  controls: SpecCoverageControls = {},
): Promise<SpecRunSummary> => {
  const { defaultWorkers, reports, selectedPaths } = await prepareSpecSelection(
    options,
    environment,
  );
  if (selectedPaths.length === 0) {
    const issue = "Cucumber selected no scenarios";
    console.error(issue);
    return { failures: [issue], success: false };
  }
  const shards = shardRoundRobin(
    selectedPaths,
    Math.max(1, controls.workers ?? defaultWorkers),
  );
  const coverageDir = controls.coverageDir ?? COVERAGE_OUTPUT_DIR;
  const runWorker = controls.runWorker ?? spawnCoverageWorker;
  const summaries = await withTempDirectory(
    { prefix: "tickets-spec-coverage-" },
    (jobDir) =>
      Promise.all(
        shards.map((shard, index) =>
          runWorkerJob(index, shard, {
            coverageDir,
            environment,
            jobDir,
            reports,
            runWorker,
            workerCount: shards.length,
          }),
        ),
      ),
  );
  const merged = mergeWorkerSummaries(
    summaries,
    shouldCheckUnusedSteps(options),
  );
  for (const issue of merged.issues) console.error(issue);
  return { failures: merged.failures, success: merged.success };
};

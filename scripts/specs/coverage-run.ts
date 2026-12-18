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
import {
  removeTreeIfPresent,
  waitForAll,
  withTempDirectory,
} from "#scripts/cleanup.ts";
import { COVERAGE_OUTPUT_DIR } from "#scripts/coverage-output.ts";
import { denoEnvWithout } from "#scripts/environment-values.ts";
import { namesInDirectory } from "#scripts/not-found.ts";
import { denoCommand } from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { readParsedJson, writeJsonFile } from "#scripts/read-json.ts";
import { shardRoundRobin } from "#scripts/test-groups.ts";
import type { SpecRunEnvironment } from "./batch.ts";
import type { SpecCoverageJob } from "./coverage-worker-job.ts";
import {
  mergeWorkerSummaries,
  reportSpecOutcome,
  type SpecRunSummary,
  type WorkerMessageSummary,
  WorkerMessageSummarySchema,
} from "./messages.ts";
import { shouldCheckUnusedSteps } from "./options.ts";
import {
  DEFAULT_SPEC_ENVIRONMENT,
  prepareSpecSelection,
  type SpecRunBaseOptions,
} from "./run.ts";

const WORKER_SCRIPT = "scripts/specs/coverage-worker.ts";
const SPEC_COVERAGE_DIR = /^specs-\d+$/;

type RunCoverageWorker = (
  jobPath: string,
  workerCoverageDir: string,
  env: Record<string, string> | undefined,
) => Promise<{ code: number; success: boolean }>;

interface SpecCoverageControls {
  coverageDir?: string;
  runWorker?: RunCoverageWorker;
}

interface WorkerRunContext {
  coverageDir: string;
  environment: SpecRunEnvironment;
  jobDir: string;
  reports: boolean;
  runWorker: RunCoverageWorker;
  workerCount: number;
}

const spawnCoverageWorker: RunCoverageWorker = async (
  jobPath,
  workerCoverageDir,
  env,
) => {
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
      clearEnv: true,
      cwd: projectRoot,
      env: { ...denoEnvWithout("DENO_COVERAGE_DIR"), ...env },
      stderr: "inherit",
      stdout: "inherit",
    },
  ).output();
  return { code: result.code, success: result.success };
};

const clearOldSpecCoverage = async (coverageDir: string): Promise<void> => {
  const dirs = await namesInDirectory(
    coverageDir,
    (entry) => entry.isDirectory && SPEC_COVERAGE_DIR.test(entry.name),
  );
  await waitForAll(
    dirs.map((name) => removeTreeIfPresent(join(coverageDir, name))),
  );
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
  const job: SpecCoverageJob = {
    paths: shard,
    reportDir,
    reports: context.reports,
    summaryPath,
    support: context.environment.support,
  };
  await writeJsonFile(jobPath, job);
  const outcome = await context.runWorker(
    jobPath,
    join(context.coverageDir, `specs-${index}`),
    context.environment.env,
  );
  if (!outcome.success) {
    throw new Error(
      `Spec coverage worker ${index} exited with code ${outcome.code}`,
    );
  }
  const summary = await readParsedJson(summaryPath, WorkerMessageSummarySchema);
  if (summary.resultSuccess && summary.startedCases !== shard.length) {
    throw new Error(
      `Spec coverage worker ${index} started ${summary.startedCases} of ${shard.length} assigned scenario(s)`,
    );
  }
  return summary;
};

/**
 * Run selected Cucumber scenarios across parallel Deno subprocesses, writing
 * V8 coverage profiles into `<coverageDir>/specs-<i>`. Existing `specs-*`
 * subdirectories in `coverageDir` are cleared first while preserving direct
 * `deno test` coverage files so both merge cleanly.
 */
export const runSpecsWithCoverage = async (
  options: SpecRunBaseOptions,
  environment: SpecRunEnvironment = DEFAULT_SPEC_ENVIRONMENT,
  controls: SpecCoverageControls = {},
): Promise<SpecRunSummary> => {
  const { defaultWorkers, reports, selectedPaths } = await prepareSpecSelection(
    options,
    environment,
  );
  if (selectedPaths.length === 0) {
    return reportSpecOutcome(mergeWorkerSummaries([], false));
  }
  const shards = shardRoundRobin(selectedPaths, defaultWorkers);
  const coverageDir = controls.coverageDir ?? COVERAGE_OUTPUT_DIR;
  await clearOldSpecCoverage(coverageDir);
  const runWorker = controls.runWorker ?? spawnCoverageWorker;
  const summaries = await withTempDirectory(
    { prefix: "tickets-spec-coverage-" },
    (jobDir) =>
      waitForAll(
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
  return reportSpecOutcome(
    mergeWorkerSummaries(summaries, shouldCheckUnusedSteps(options)),
  );
};

import type { VerificationJob } from "#scripts/verify-models/runner/jobs.ts";
import type { PassStore } from "#scripts/verify-models/runner/run.ts";
import {
  type ModelRun,
  runnerFor,
} from "#scripts/verify-models/runner/runners.ts";

const hasUncachedCheck = async (
  job: VerificationJob,
  work: string,
  passes: PassStore,
): Promise<boolean> => {
  const statuses = await Promise.all(
    job.checks(work).map((check) => passes(check)),
  );
  return statuses.some((status) => status !== "known");
};

/** Return the model runs that have at least one check absent from the pass
 *  store, keeping job order and runner assignments. */
export const uncachedModelRuns = async (
  jobs: readonly VerificationJob[],
  work: string,
  passes: PassStore,
): Promise<ModelRun[]> => {
  const misses = await Promise.all(
    jobs.map((job) => hasUncachedCheck(job, work, passes)),
  );
  return jobs
    .filter((_, index) => misses[index])
    .map(({ model }) => ({ model, runner: runnerFor(model) }));
};

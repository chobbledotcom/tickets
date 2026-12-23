import type { ModelCheck } from "#scripts/verify-models/jobs.ts";
import type { PassStore } from "#scripts/verify-models/run.ts";
import { type ModelRun, modelRuns } from "#scripts/verify-models/runners.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";

const hasUncachedCheck = async (
  checks: readonly ModelCheck[],
  passes: PassStore,
): Promise<boolean> => {
  const known = await Promise.all(checks.map((check) => passes.known(check)));
  return known.some((hit) => !hit);
};

/** Return the model runs that have at least one check absent from the pass
 *  store, keeping registry order and runner assignments. */
export const uncachedModelRuns = async (
  modules: readonly VerificationModule[],
  checks: readonly ModelCheck[],
  passes: PassStore,
): Promise<ModelRun[]> => {
  const byModule = Map.groupBy(checks, (check) => check.module);
  const candidates = modelRuns(modules);
  const misses = await Promise.all(
    candidates.map((run) =>
      hasUncachedCheck(byModule.get(run.model) ?? [], passes),
    ),
  );
  return candidates.filter((_, index) => misses[index]);
};

import { modelNames } from "#scripts/verify-models/jobs.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";

/** The runner variable that a model gets when it is not named in
 *  `MODEL_RUNNERS`. */
export const DEFAULT_RUNNER = "RUNNER_2";

/** Slow models get more cores. A runner costs per minute in proportion to its
 *  cores, so a larger runner pays only when it finishes twice as fast. */
export const MODEL_RUNNERS: Readonly<Record<string, string>> = {
  ModalFocus: "RUNNER_4",
  SubscriptionLifecycle: "RUNNER_8",
  SubscriptionRenewals: "RUNNER_4",
};

/** One model check job: the model and the Actions variable that names its
 *  runner. */
export type ModelRun = { readonly model: string; readonly runner: string };

export const runnerFor = (model: string): string =>
  MODEL_RUNNERS[model] ?? DEFAULT_RUNNER;

/** The model check jobs, in registry order, each with its runner. */
export const modelRuns = (modules: readonly VerificationModule[]): ModelRun[] =>
  modelNames(modules).map((model) => ({ model, runner: runnerFor(model) }));

import { join } from "@std/path";
import { ownValue } from "#scripts/fp.ts";
import {
  conformanceChecks,
  prepareConformance,
} from "#scripts/verify-models/conformance/suite.ts";
import {
  modelJob,
  type VerificationJob,
} from "#scripts/verify-models/runner/jobs.ts";
import {
  TRANSLATOR,
  type VerificationModule,
} from "#scripts/verify-models/spec.ts";
import { requireValue } from "#shared/required-value.ts";

/** The runner variable that a model gets when it is not named in
 *  `MODEL_RUNNERS`. */
export const DEFAULT_RUNNER = "RUNNER_2";

/** Compare the total cost per check before you change the runner. */
export const MODEL_RUNNERS: Readonly<Record<string, string>> = {
  SubscriptionLifecycle: "RUNNER_8",
};

/** One model check job: the model and the Actions variable that names its
 *  runner. */
export type ModelRun = { readonly model: string; readonly runner: string };

export const runnerFor = (model: string): string =>
  ownValue(MODEL_RUNNERS, model) ?? DEFAULT_RUNNER;

type VerificationCommand =
  | { kind: "list"; runs: ModelRun[] }
  | { kind: "plan"; jobs: VerificationJob[] }
  | { kind: "check"; jobs: VerificationJob[] }
  | { kind: "prepare"; job: VerificationJob; work: string };

const translatorJob: VerificationJob = {
  checks: (work) => conformanceChecks(join(work, TRANSLATOR)),
  model: TRANSLATOR,
  prepare: (work) => prepareConformance(join(work, TRANSLATOR)),
};

/** The CI matrix, the local check and each producer use the same jobs. */
export const verificationCommand = (
  modules: readonly VerificationModule[],
  sourceDirectory: string,
  args: readonly string[],
): VerificationCommand => {
  if (modules.some(({ module }) => module === TRANSLATOR)) {
    throw new Error(`${TRANSLATOR} is reserved for the translator checks.`);
  }
  const helpers = modules
    .filter(({ kind }) => kind === "helper")
    .map(({ module }) => module);
  const jobs = [
    ...modules.flatMap((entry) =>
      entry.kind === "model" ? [modelJob(entry, helpers, sourceDirectory)] : [],
    ),
    translatorJob,
  ];
  const [mode, name, work] = args;
  const named = (model: string) =>
    requireValue(
      jobs.find((job) => job.model === model),
      `No registered model has the name ${model}.`,
    );
  if (args.length === 0) return { jobs, kind: "check" };
  if (mode === "--list" && args.length === 1) {
    return {
      kind: "list",
      runs: jobs.map(({ model }) => ({ model, runner: runnerFor(model) })),
    };
  }
  if (mode === "--plan" && args.length === 1) {
    return { jobs, kind: "plan" };
  }
  if (mode === "--model" && name && args.length === 2) {
    return { jobs: [named(name)], kind: "check" };
  }
  if (mode === "--prepare" && name && work && args.length === 3) {
    return { job: named(name), kind: "prepare", work };
  }
  throw new Error(
    "Usage: verify-models.ts [--list | --plan | --model <module> | --prepare <module> <directory>]",
  );
};

/** Check every declared model with the pinned Apalache package from devenv. */
import { join } from "node:path";
import { checkVerification } from "#scripts/check-tla/run.ts";
import { removeTree } from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { makeScratchDir } from "#scripts/scratch.ts";
import {
  APALACHE_VERSION,
  CHECKER,
  checkArgs,
  modulesFor,
  plannedChecks,
  prepareArgs,
  prepareModel,
} from "#scripts/verify-models/jobs.ts";
import { forgetOldPasses, passStore } from "#scripts/verify-models/passes.ts";
import { uncachedModelRuns } from "#scripts/verify-models/plan.ts";
import { VERIFICATION_MODULES } from "#scripts/verify-models/registry.ts";
import {
  COMMAND_TIMEOUT_MS,
  outputOf,
  runChecks,
  runPool,
  secondsSince,
} from "#scripts/verify-models/run.ts";
import { modelRuns } from "#scripts/verify-models/runners.ts";
import { workerCount } from "#scripts/verify-models/workers.ts";

const sources = join(projectRoot, "verification");

/** Each model gets a process of its own, so the producers of two models can
 *  hold their databases at the same time. */
const prepareInProcess =
  (work: string, log: (line: string) => void = console.log) =>
  async (module: string): Promise<void> => {
    const started = performance.now();
    const result = await outputOf(
      Deno.execPath(),
      prepareArgs(module, work),
      projectRoot,
      COMMAND_TIMEOUT_MS.prepare,
    );
    if (!result.success) {
      throw new Error(`The ${module} producer failed.\n${result.output}`);
    }
    log(`Prepared ${module} (${secondsSince(started)} seconds).`);
  };

const preparePlannedChecks = async (
  only: string | undefined,
  workersFor: (cores: number) => number,
  log: (line: string) => void,
) => {
  if ((await checkVerification({ log, logError: console.error })) !== 0) {
    throw new Error(
      "The TLA source declarations failed their standards check.",
    );
  }
  const work = await makeScratchDir("machine-proofs-");
  const checks = plannedChecks(modulesFor(VERIFICATION_MODULES, only), work);
  const cores = navigator.hardwareConcurrency;
  const workers = workersFor(cores);
  await runPool(
    [...new Set(checks.map((check) => check.module))],
    workers,
    prepareInProcess(work, log),
  );
  return { checks, work, workers };
};

const planUncached = async (): Promise<void> => {
  const { checks, work } = await preparePlannedChecks(
    undefined,
    (cores) => Math.max(1, cores),
    console.error,
  );
  const passes = await passStore(
    join(projectRoot, ".verify-models-passes"),
    `${CHECKER} ${APALACHE_VERSION}`,
  );
  const runs = await uncachedModelRuns(VERIFICATION_MODULES, checks, passes);
  await removeTree(work);
  console.log(JSON.stringify(runs));
};

const checkAll = async (only: string | undefined): Promise<void> => {
  const { checks, work, workers } = await preparePlannedChecks(
    only,
    (cores) => {
      const count = workerCount(cores, Deno.systemMemoryInfo().available);
      console.log(`Run ${count} workers on ${cores} cores.`);
      return count;
    },
    console.log,
  );
  const version = await outputOf(
    CHECKER,
    ["version"],
    work,
    COMMAND_TIMEOUT_MS.version,
  );
  if (!version.success) {
    throw new Error(`The checker gave no version.\n${version.output}`);
  }
  const passDirectory = join(projectRoot, ".verify-models-passes");
  await runChecks(
    checks,
    (check) =>
      outputOf(
        CHECKER,
        checkArgs(check),
        check.directory,
        COMMAND_TIMEOUT_MS.check,
      ),
    workers,
    await passStore(passDirectory, `${CHECKER} ${version.output.trim()}`),
  );
  await forgetOldPasses(passDirectory, Date.now());
  await removeTree(work);
  console.log(
    "All model initial states and unrestricted steps passed. Every negative control produced a counterexample.",
  );
};

const [mode, module, work] = Deno.args;
if (mode === undefined) {
  await checkAll(undefined);
} else if (mode === "--list") {
  console.log(JSON.stringify(modelRuns(VERIFICATION_MODULES)));
} else if (mode === "--plan") {
  await planUncached();
} else if (mode === "--model" && module !== undefined) {
  await checkAll(module);
} else if (mode === "--prepare" && module !== undefined && work !== undefined) {
  await prepareModel(VERIFICATION_MODULES, module, sources, work);
} else {
  throw new Error(
    "Usage: verify-models.ts [--list | --plan | --model <module> | --prepare <module> <directory>]",
  );
}

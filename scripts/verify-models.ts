/** Check every declared model with the pinned Apalache package from devenv. */
import { join } from "@std/path";
import { type CheckOutput, consoleOutput } from "#scripts/check-report.ts";
import { checkVerification } from "#scripts/check-tla/run.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { VERIFICATION_MODULES } from "#scripts/verify-models/registry.ts";
import {
  APALACHE_VERSION,
  CHECKER,
  checkArgs,
  prepareArgs,
  type VerificationJob,
} from "#scripts/verify-models/runner/jobs.ts";
import {
  forgetOldPasses,
  passStore,
} from "#scripts/verify-models/runner/passes.ts";
import { uncachedModelRuns } from "#scripts/verify-models/runner/plan.ts";
import {
  COMMAND_TIMEOUT_MS,
  outputOf,
  runChecks,
  runPool,
  secondsSince,
  withProofDirectory,
} from "#scripts/verify-models/runner/run.ts";
import { verificationCommand } from "#scripts/verify-models/runner/runners.ts";
import { workerCount } from "#scripts/verify-models/runner/workers.ts";

const sources = join(projectRoot, "verification");

/** Each model gets a process of its own, so the producers of two models can
 *  hold their databases at the same time. */
const prepareInProcess =
  (work: string, log: (line: string) => void = console.log) =>
  async ({ model }: VerificationJob): Promise<void> => {
    log(`Prepare ${model}.`);
    const started = performance.now();
    const result = await outputOf(
      Deno.execPath(),
      prepareArgs(model, work),
      projectRoot,
      COMMAND_TIMEOUT_MS.prepare,
      work,
    );
    if (result.code !== 0) {
      throw new Error(
        `The ${model} producer failed. Read ${work}.\n${result.output}`,
      );
    }
    log(`Prepared ${model} (${secondsSince(started)} seconds).`);
  };

type VerificationRun = (
  jobs: readonly VerificationJob[],
  workers: number,
  work: string,
) => Promise<void>;

const planUncached: VerificationRun = async (jobs, workers, work) => {
  await runPool(jobs, workers, prepareInProcess(work, console.error));
  const passes = await passStore(
    join(projectRoot, ".verify-models-passes"),
    `${CHECKER} ${APALACHE_VERSION}`,
  );
  const runs = await uncachedModelRuns(jobs, work, passes);
  console.log(JSON.stringify(runs));
};

const checkAll: VerificationRun = async (jobs, workers, work) => {
  const checks = jobs.flatMap((job) => job.checks(work));
  console.log(
    `Run ${checks.length} checks with ${workers} workers. Work directory: ${work}.`,
  );
  const version = await outputOf(
    CHECKER,
    ["version"],
    work,
    COMMAND_TIMEOUT_MS.version,
  );
  if (version.code !== 0) {
    throw new Error(`The checker gave no version.\n${version.output}`);
  }
  await runPool(jobs, workers, prepareInProcess(work));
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
};

const requireValidDeclarations = async (
  output: CheckOutput = consoleOutput,
): Promise<void> => {
  if ((await checkVerification(output)) !== 0) {
    throw new Error(
      "The TLA source declarations failed their standards check.",
    );
  }
};

const command = verificationCommand(VERIFICATION_MODULES, sources, Deno.args);
if (command.kind === "list") {
  console.log(JSON.stringify(command.runs));
} else if (command.kind === "prepare") {
  await command.job.prepare(command.work);
} else if (command.kind === "plan") {
  await requireValidDeclarations({
    log: console.error,
    logError: console.error,
  });
  const workers = Math.max(1, navigator.hardwareConcurrency);
  await withProofDirectory((work) => planUncached(command.jobs, workers, work));
} else {
  await requireValidDeclarations();
  const workers = workerCount(
    navigator.hardwareConcurrency,
    Deno.systemMemoryInfo().available,
  );
  await withProofDirectory((work) => checkAll(command.jobs, workers, work));
  console.log(
    "All selected checks passed. Every fault produced its expected counterexample.",
  );
}

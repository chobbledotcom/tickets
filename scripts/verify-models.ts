/** Check every declared model with the pinned Apalache package from devenv. */
import { join } from "@std/path";
import { checkVerification } from "#scripts/check-tla/run.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { VERIFICATION_MODULES } from "#scripts/verify-models/registry.ts";
import {
  CHECKER,
  checkArgs,
  prepareArgs,
  type VerificationJob,
} from "#scripts/verify-models/runner/jobs.ts";
import {
  forgetOldPasses,
  passStore,
} from "#scripts/verify-models/runner/passes.ts";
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
  (work: string) =>
  async ({ model }: VerificationJob): Promise<void> => {
    console.log(`Prepare ${model}.`);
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
    console.log(`Prepared ${model} (${secondsSince(started)} seconds).`);
  };

const checkAll = async (
  jobs: readonly VerificationJob[],
  workers: number,
  work: string,
): Promise<void> => {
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

const command = verificationCommand(VERIFICATION_MODULES, sources, Deno.args);
if (command.kind === "list") {
  console.log(JSON.stringify(command.runs));
} else if (command.kind === "prepare") {
  await command.job.prepare(command.work);
} else {
  if ((await checkVerification()) !== 0) {
    throw new Error(
      "The TLA source declarations failed their standards check.",
    );
  }
  const workers = workerCount(
    navigator.hardwareConcurrency,
    Deno.systemMemoryInfo().available,
  );
  await withProofDirectory((work) => checkAll(command.jobs, workers, work));
  console.log(
    "All selected checks passed. Every fault produced its expected counterexample.",
  );
}

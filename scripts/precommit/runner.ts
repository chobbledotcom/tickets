import { lazyRef } from "#fp";
import { readStream } from "#scripts/stream-lines.ts";
import { precommitDenoJobs } from "#scripts/workers.ts";
import { bold, dim, green, red, yellow } from "./colors.ts";
import { runCommand, runInteractiveCommand, splitCommand } from "./git.ts";
import { withPrecommitLock } from "./lock.ts";
import { getMergeConflictWarning } from "./merge-warning.ts";
import { promptToPushCheckedInChanges, shouldPushFromAnswer } from "./push.ts";
import { runChecksBeforePush } from "./run-order.ts";
import {
  type PrecommitStatusProducer,
  runWithPrecommitStatus,
} from "./status.ts";
import { getSteps, type Step } from "./steps.ts";
import {
  canPrompt,
  canShowProgress,
  currentTerminalState,
} from "./terminal.ts";
import { write } from "./write.ts";

const canPromptNow = (): boolean => canPrompt(currentTerminalState());

const canShowProgressNow = (): boolean =>
  canShowProgress(currentTerminalState());

/** True when running in CI (the --ci flag or a CI env var is set) */
const isCi = (): boolean =>
  Deno.args.includes("--ci") || Boolean(Deno.env.get("CI"));

const warnAboutMergeConflicts = async (): Promise<void> => {
  try {
    const warning = await getMergeConflictWarning(runCommand);
    if (warning) console.warn(yellow(warning));
  } catch {
    // This check is advisory only; never block precommit if Git probing fails.
  }
};

const readPromptLine = async (): Promise<string> => {
  const buffer = new Uint8Array(1024);
  const bytesRead = await Deno.stdin.read(buffer);
  if (bytesRead === null) return "";
  return new TextDecoder().decode(buffer.subarray(0, bytesRead));
};

const confirmPush = async (message: string): Promise<boolean> => {
  write(message);
  return shouldPushFromAnswer(await readPromptLine());
};

const runStep = async (step: Step): Promise<boolean> => {
  const prefix = `  ${step.name} … `;
  write(prefix);
  const start = performance.now();
  const [command, args] = splitCommand(step.cmd, `command for ${step.name}`);

  const cmd = new Deno.Command(command, {
    args,
    stderr: "piped",
    stdout: "piped",
  });

  const child = cmd.spawn();
  const [getProgress, setProgress] = lazyRef(() => "");
  const updateProgress = (line: string): void => {
    if (!step.progress || !canShowProgressNow()) return;
    const next = step.progress(line);
    if (!next || next === getProgress()) return;
    setProgress(next);
    write(`\r\x1b[2K${prefix}${next} `);
  };

  const stdoutTask = readStream(child.stdout, updateProgress);
  const stderrTask = readStream(child.stderr, updateProgress);
  const [status, stdout, stderr] = await Promise.all([
    child.status,
    stdoutTask,
    stderrTask,
  ]);
  const elapsed = ((performance.now() - start) / 1000).toFixed(1);
  if (getProgress()) write(`\r\x1b[2K${prefix}`);
  const success = status.success;
  write(`${success ? green("✓") : red("✗")} ${dim(`${elapsed}s`)}\n`);

  if (!success) {
    const output = step.filterOutput
      ? step.filterOutput(stdout, stderr)
      : [stdout, stderr].filter(Boolean).join("\n");
    if (output) console.log(output);
  }

  if (success && step.summary) {
    const summary = await step.summary(stdout, stderr);
    if (summary) console.log(summary);
  }

  return success;
};

const runSteps = async (status: PrecommitStatusProducer): Promise<void> => {
  const steps = getSteps();
  for (const step of steps) {
    const passed = await status.runStep(step.name, () => runStep(step));
    if (!passed) {
      console.log(`\n${red("precommit failed")} at ${step.name}`);
      throw new Error("Precommit check failed");
    }
  }

  console.log(`\n${green("precommit passed")}`);
};

const pushCheckedInChanges = async (): Promise<void> => {
  const pushSucceeded = await promptToPushCheckedInChanges({
    confirm: confirmPush,
    isInteractive: canPromptNow,
    push: runInteractiveCommand,
    run: runCommand,
  });
  if (!pushSucceeded) {
    console.log(red("git push failed"));
    throw new Error("Git push failed");
  }
};

export const main = async (): Promise<void> => {
  await runWithPrecommitStatus(async (status) => {
    const ci = isCi();
    if (ci && !Deno.env.get("CI")) {
      // single-assignment-ignore: sets CI environment variable for child steps
      Deno.env.set("CI", "1");
    }
    // Cap test parallelism for the run. CI uses every thread; a local git hook
    // uses (threads / 2) - 1 so the editor and foreground work keep headroom.
    // A valid explicit DENO_JOBS wins; replace invalid values with the
    // default. The default takes the coverage gate's worker cap, because the
    // run's test step is the coverage gate.
    const jobs = precommitDenoJobs(
      navigator.hardwareConcurrency,
      ci,
      Deno.env.get("DENO_JOBS"),
    );
    // single-assignment-ignore: sets DENO_JOBS environment variable for child steps
    Deno.env.set("DENO_JOBS", String(jobs));
    console.log(bold(ci ? "precommit (ci)" : "precommit"));
    await warnAboutMergeConflicts();
    await runChecksBeforePush(
      ci,
      () => runSteps(status),
      pushCheckedInChanges,
      withPrecommitLock,
    );
    return 0;
  });
};

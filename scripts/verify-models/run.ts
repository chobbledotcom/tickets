import { assert } from "@std/assert";
import { lazyRef } from "#fp";
import { removeTree, stopProcess } from "#scripts/process.ts";
import { makeScratchDir } from "#scripts/scratch.ts";
import {
  type CheckerResult,
  requireCounterexample,
} from "#scripts/verify-models/check.ts";
import type { ModelCheck } from "#scripts/verify-models/jobs.ts";
import { CHECK_PHASES } from "#scripts/verify-models/spec.ts";

/** Keep all available inputs on failure, even if no checker could start. */
export const withProofDirectory = async (
  run: (work: string) => Promise<void>,
): Promise<void> => {
  const work = await makeScratchDir("machine-proofs-");
  try {
    await run(work);
    await removeTree(work);
  } catch (error) {
    console.error(`Model checks failed. Read ${work}.`);
    throw error;
  }
};

/** A timeout is a failed run, not evidence of an unsafe transition. */
export const COMMAND_TIMEOUT_MS = {
  check: 30 * 60_000,
  prepare: 15 * 60_000,
  version: 60_000,
} as const;

/** Stop a stalled child, retain both streams, and never return a timed-out
 *  verdict as evidence for a negative control. */
export const outputOf = async (
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  work = cwd,
): Promise<CheckerResult> => {
  const child = new Deno.Command(command, {
    args,
    cwd,
    stderr: "piped",
    stdout: "piped",
  }).spawn();
  const output = child.output();
  const [getStopping, setStopping] = lazyRef<Promise<void> | undefined>(
    () => undefined,
  );
  const deadline = Promise.withResolvers<Deno.CommandOutput>();
  const timer = setTimeout(() => {
    const stopping = stopProcess(child, 5_000);
    setStopping(stopping);
    stopping.then(() => output).then(deadline.resolve, deadline.reject);
  }, timeoutMs);
  try {
    const result = await Promise.race([output, deadline.promise]);
    const stopping = getStopping();
    await stopping;
    const decoder = new TextDecoder();
    const text = `${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}`;
    if (stopping !== undefined) {
      throw new Error(
        `${command} timed out after ${timeoutMs / 1000} seconds. Read ${work}.\n${text}`,
      );
    }
    return { code: result.code, output: text };
  } finally {
    clearTimeout(timer);
  }
};

type CheckRunner = (check: ModelCheck) => Promise<CheckerResult>;

/** A miss gives the caller a way to record only the inputs it checked. */
export type PassStore = (
  check: ModelCheck,
) => Promise<"known" | (() => Promise<void>)>;

const checkOne = async (
  check: ModelCheck,
  run: CheckRunner,
  passes: PassStore,
): Promise<void> => {
  const name =
    check.kind === "proof"
      ? CHECK_PHASES[check.phase].name
      : `${check.name} counterexample`;
  const label = `${check.module}: ${name}`;
  const record = await passes(check);
  if (record === "known") {
    console.log(`Passed ${label} (same inputs as an earlier pass).`);
    return;
  }
  console.log(`Check ${label}.`);
  const started = performance.now();
  const result = await run(check);
  if (check.kind === "control") {
    await requireCounterexample(result, check);
  } else if (result.code !== 0) {
    throw new Error(
      `${label} failed. Read ${check.directory}.\n${result.output}`,
    );
  }
  await record();
  console.log(`Passed ${label} (${secondsSince(started)} seconds).`);
};

/** The time since a start, in seconds, as a check line prints it. */
export const secondsSince = (started: number): string =>
  ((performance.now() - started) / 1000).toFixed(3);

/** Keep a fixed number of tasks active. Stop new work on failure, and await
 *  every active task before the caller returns. */
export const runPool = async <Item>(
  items: readonly Item[],
  workers: number,
  task: (item: Item) => Promise<void>,
): Promise<void> => {
  assert(
    Number.isSafeInteger(workers) && workers >= 1,
    "The worker count must be a positive integer.",
  );
  const pending = items.values();
  const [isStopped, setStopped] = lazyRef(() => false);
  const worker = async (): Promise<void> => {
    while (!isStopped()) {
      const next = pending.next();
      if (next.done) return;
      try {
        await task(next.value);
      } catch (error) {
        setStopped(true);
        throw error;
      }
    }
  };
  // Each check is one JVM. Never start the whole queue.
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(items.length, workers) }, worker),
  );
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
};

export const runChecks = (
  checks: readonly ModelCheck[],
  run: CheckRunner,
  workers: number,
  passes: PassStore,
): Promise<void> =>
  runPool(checks, workers, (check) => checkOne(check, run, passes));

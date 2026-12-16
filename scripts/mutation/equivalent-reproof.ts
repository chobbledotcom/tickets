/**
 * The audit's distinguishing-input phase.
 *
 * Existing tests can disprove a recorded reason. The runner's direct stage
 * handles asset rebuilds and test state. The audit removes the records for
 * mutants that the tests kill.
 *
 * A survivor keeps its entry. This phase never proves equivalence — it can
 * only disprove it — so an entry the direct tests leave standing is still
 * exactly as proved as it was, by the reason a person wrote beside it.
 */

import { compact, mapSequential } from "#fp";
import { rel } from "#scripts/project-root.ts";
import { remembered } from "#shared/remembered.ts";
import type { ReproveOutcome } from "./equivalent-audit.ts";
import { type ResolvedEntry, summarizeEntries } from "./equivalent-registry.ts";
import type { FileMutationPlan, MutantEvaluation } from "./evaluate.ts";
import type { TestRunConfig } from "./execution.ts";
import type { Mutant } from "./generate.ts";

export interface ReproveDeps {
  /** Concurrent test batches per entry, sized the way the runner sizes them. */
  batchJobs: number;
  /** One plan per file, carrying the runner's asset and state handling. */
  createPlan(
    file: string,
    directTestFiles: string[],
  ): Promise<FileMutationPlan>;
  /** Each file's direct tests — the only tests this phase runs. A file with
   * none has no distinguishing input to attempt, and its entries stand. */
  directTestFiles(files: string[]): Promise<Map<string, string[]>>;
  /** The harness environment the child test processes inherit. */
  env: Record<string, string>;
  /** The runner's own mutant evaluation, direct tests only. */
  evaluate(
    plan: FileMutationPlan,
    mutant: Mutant,
    run: TestRunConfig,
    signal: AbortSignal,
  ): Promise<MutantEvaluation>;
  /** The original text's direct-test run, taken once per file before its
   * mutants: a suite that already fails distinguishes nothing. */
  evaluateBaseline(
    plan: FileMutationPlan,
    run: TestRunConfig,
    signal: AbortSignal,
  ): Promise<MutantEvaluation>;
}

/** The test-run configuration one file's direct stage uses. The reproof sweep
 *  has no measured baseline, so its batches carry no limit: only the run's own
 *  signal stops them. */
const runConfigFor = (
  plan: FileMutationPlan,
  deps: ReproveDeps,
): TestRunConfig => ({
  batchJobs: deps.batchJobs,
  env: deps.env,
  limitMs: null,
  testFiles: plan.directTestFiles,
});

/** The file's original-text run, taken once per file. A suite that already
 * fails distinguishes nothing, so a red baseline stops the sweep: pruning on
 * it would record a kill the mutant did not cause. */
const requireBaseline = (
  deps: ReproveDeps,
  signal: AbortSignal,
): ((plan: FileMutationPlan) => Promise<MutantEvaluation>) =>
  remembered(async (plan: FileMutationPlan): Promise<MutantEvaluation> => {
    const baseline = await deps.evaluateBaseline(
      plan,
      runConfigFor(plan, deps),
      signal,
    );
    if (baseline.status === "cancelled") signal.throwIfAborted();
    if (baseline.status !== "survived") {
      throw new Error(
        `Unmutated ${rel(plan.file)} does not pass its direct tests, so they cannot distinguish anything.`,
      );
    }
    return baseline;
  });

/**
 * Run the distinguishing attempt for every entry, in the order the registry
 * lists them. Only a kill changes anything: the outcome names the entries to
 * prune, and everything else stands exactly as it stood.
 */
export const reproveEntries = async (
  entries: ResolvedEntry[],
  deps: ReproveDeps,
  signal: AbortSignal,
): Promise<ReproveOutcome> => {
  const files = [...new Set(entries.map((entry) => entry.file))];
  const direct = await deps.directTestFiles(files);
  const plans = new Map(
    compact(
      await mapSequential(
        async (file: string): Promise<[string, FileMutationPlan] | null> => {
          const testFiles = direct.get(file) ?? [];
          if (testFiles.length === 0) return null;
          return [file, await deps.createPlan(file, testFiles)];
        },
      )(files),
    ),
  );

  const checkBaseline = requireBaseline(deps, signal);
  const verdicts = await mapSequential(async (entry: ResolvedEntry) => {
    signal.throwIfAborted();
    const plan = plans.get(entry.file);
    if (!plan) return { entry, kind: "untested" as const };
    await checkBaseline(plan);
    const evaluation = await deps.evaluate(
      plan,
      entry.mutant,
      runConfigFor(plan, deps),
      signal,
    );
    return evaluation.status === "killed"
      ? { entry, kind: "killed" as const }
      : { entry, kind: "survived" as const };
  })(entries);
  // An abort that lands on the last entry must not read as a clean run: the
  // caller prunes on this outcome, and a partial prune survives the copy-back.
  signal.throwIfAborted();
  const { chunks: killedChunks, lines: killedLines } = summarizeEntries(
    verdicts.flatMap((verdict) =>
      verdict.kind === "killed" ? [verdict.entry] : [],
    ),
  );
  return {
    killedChunks,
    killedLines,
    untested: verdicts.flatMap((verdict) =>
      verdict.kind === "untested" ? [verdict.entry.line] : [],
    ),
  };
};

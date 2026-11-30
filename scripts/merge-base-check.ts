/**
 * IO shell for a check that compares the working tree with the merge base on
 * `origin/main`: find the merge base, read what the check needs from it, and
 * report the findings in the house shape.
 */

import type { CheckOutput } from "#scripts/check-report.ts";
import { type CheckWords, reportFound } from "#scripts/check-runner.ts";
import { mergeBaseOrThrow, type RunCommand } from "#scripts/precommit/git.ts";

/** One merge-base check: what it reads at the base, what it finds against
 * that, and its words. */
export interface MergeBaseCheck<Base> {
  findings: (base: Base) => string[];
  /** Names the check in the error when `origin/main` is absent. */
  label: string;
  readBase: (run: RunCommand, mergeBase: string) => Promise<Base>;
  words: CheckWords;
}

/** Run one merge-base check and return the process exit code with the
 * report printed. */
export const mergeBaseCheckExit = async <Base>(
  check: MergeBaseCheck<Base>,
  run: RunCommand,
  output: CheckOutput,
): Promise<number> => {
  const mergeBase = await mergeBaseOrThrow(run, check.label);
  return reportFound(
    output,
    check.findings(await check.readBase(run, mergeBase)),
    check.words,
  );
};

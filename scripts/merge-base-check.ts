/**
 * IO shell for a check that compares the working tree with the merge base on
 * `origin/main`: read what the check needs from it, and report the findings in
 * the house shape.
 */

import type { CheckOutput } from "#scripts/check-report.ts";
import { type CheckWords, reportFound } from "#scripts/check-runner.ts";
import type { RunCommand } from "#scripts/precommit/git.ts";

/** One merge-base check: what it reads at the base, what it finds against
 * that, and its words. */
export interface MergeBaseCheck<Base> {
  findings: (base: Base) => string[];
  readBase: (run: RunCommand, mergeBase: string) => Promise<Base>;
  words: CheckWords;
}

/** Report one merge-base check at `mergeBase` and return its exit code. */
export const mergeBaseCheckExit = async <Base>(
  mergeBase: string,
  check: MergeBaseCheck<Base>,
  run: RunCommand,
  output: CheckOutput,
): Promise<number> =>
  reportFound(
    output,
    check.findings(await check.readBase(run, mergeBase)),
    check.words,
  );

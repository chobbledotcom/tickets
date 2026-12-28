/**
 * IO shell for the no-JavaScript check: reads the paths git tracks and hands
 * them to the rule. Built bundles are not tracked, so they never count.
 */

import { type CheckOutput, reportCheck } from "#scripts/check-report.ts";
import { gitNullPaths, type RunCommand } from "#scripts/precommit/git.ts";
import { javascriptFindings } from "./rules.ts";

/** Check that git tracks no JavaScript file. */
export const runNoJsCheck = async (
  run: RunCommand,
  output: CheckOutput,
): Promise<number> =>
  reportCheck({
    ...output,
    found: javascriptFindings(await gitNullPaths(run, ["ls-files", "-z"])),
    guide: '"Runtime Environment" in AGENTS.md',
    noun: "JavaScript file",
    success: "Every tracked source file is TypeScript.",
  });

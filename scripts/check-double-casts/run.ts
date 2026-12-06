/**
 * IO shell for the double-cast check: runs the per-file rule over the source
 * trees (see "Offensive Programming" in AGENTS.md). Kept thin so the logic
 * stays testable.
 */

import { perFileCheck } from "#scripts/check-runner.ts";
import { collectGateScriptFiles } from "#scripts/walk-files.ts";
import { findIssues } from "./rules.ts";

/** Check every source tree for `as unknown as` casts. */
export const runDoubleCastsCheck = perFileCheck(
  collectGateScriptFiles,
  findIssues,
  {
    guide: '"Offensive Programming" in AGENTS.md',
    noun: "double-cast",
    success: "No file casts through `unknown`.",
  },
);

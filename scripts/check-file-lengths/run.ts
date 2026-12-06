/**
 * IO shell for the file-length checks: runs a per-file rule over the source
 * trees (see "Keep code and test files under ~400 lines" in AGENTS.md). Kept
 * thin so the logic stays testable.
 */

import { perFileCheck } from "#scripts/check-runner.ts";
import { collectGateFiles } from "#scripts/walk-files.ts";
import { findIssues, LINE_LIMIT } from "./rules.ts";

/** Check every source tree for a file over the 500-line limit. */
export const runFileLengthCheck = perFileCheck(
  collectGateFiles,
  (file, content) => findIssues(file, content, LINE_LIMIT),
  {
    guide: '"Keep code and test files under ~400 lines" in AGENTS.md',
    noun: "file-length",
    success: "Every source file sits at or under the 500-line limit.",
  },
);

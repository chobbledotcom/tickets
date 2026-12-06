/**
 * IO shell for the alias checks: runs a per-file rule over the source trees
 * (see "No aliases" in AGENTS.md). Kept thin so the logic stays testable.
 */

import { perFileCheck } from "#scripts/check-runner.ts";
import { collectGateScriptFiles } from "#scripts/walk-files.ts";
import { findIssues } from "./rules.ts";

/** Check every source tree for import, export, type, and constant aliases. */
export const runAliasCheck = perFileCheck(collectGateScriptFiles, findIssues, {
  guide: '"No aliases" in AGENTS.md',
  noun: "alias",
  success: "Every name says what it names.",
});

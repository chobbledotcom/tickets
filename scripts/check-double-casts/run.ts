/**
 * IO shell for the double-cast check: runs the per-file rule over the source
 * trees (see "Offensive Programming" in AGENTS.md). Kept thin so the logic
 * stays testable.
 */

import { fileCountRatchet } from "#scripts/registry-ratchet/file-counts.ts";
import { collectGateScriptFiles } from "#scripts/walk-files.ts";
import { countDoubleCasts, findIssues } from "./rules.ts";

/** Check every source tree for `as unknown as` casts against the accepted
 * counts in the baseline. */
export const doubleCastsRatchet = fileCountRatchet({
  collect: collectGateScriptFiles,
  countOf: countDoubleCasts,
  name: "double-casts",
  rule: findIssues,
});

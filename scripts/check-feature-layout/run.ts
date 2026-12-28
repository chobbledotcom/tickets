/**
 * IO shell for the feature-layout checks: walks `src` and reports what the
 * pure rules in `rules.ts` flag.
 */

import { createPathCheck, formatFinding } from "#scripts/check-report.ts";
import { collectSourceFiles } from "#scripts/walk-files.ts";
import { findFeatureLayoutIssues } from "./rules.ts";

export const SOURCE_DIR = "src";

/**
 * Check every collocated feature folder under `root/features/`. Logs a line
 * per issue (or a success line) and returns the exit code: 0 when clean, 1
 * otherwise.
 */
export const runFeatureLayoutCheck = createPathCheck<string>({
  collect: async (root) =>
    findFeatureLayoutIssues(await collectSourceFiles(root)).map((issue) =>
      formatFinding(issue.file, issue),
    ),
  guide: "Standard feature folder layout under src/features/",
  noun: "feature layout",
  success: (root) =>
    `Every feature folder in ${root}/features/ uses standard entry filenames.`,
});

/**
 * IO shell for the comment-language check: walks `src/` and reports every
 * Simplified Technical English finding in source comments. Shipped dated
 * migrations stay out because their prose is append-only history.
 */

import { perFileCheck } from "#scripts/check-runner.ts";
import { collectGateScriptFiles } from "#scripts/walk-files.ts";
import { isShippedMigration } from "./run.ts";
import { findCommentSteIssues } from "./ste.ts";

export const runCommentSteCheck = perFileCheck(
  collectGateScriptFiles,
  (file, content) =>
    isShippedMigration(file) ? [] : findCommentSteIssues(content),
  {
    guide: '"Simplified Technical English" in AGENTS.md',
    noun: "comment-language",
    success: "Every comment in src passes the comment-language checks.",
  },
);

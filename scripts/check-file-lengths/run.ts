/**
 * IO shell for the file-length checks: runs a per-file rule over the source
 * trees (see "Keep code and test files under ~400 lines" in AGENTS.md). Kept
 * thin so the logic stays testable.
 */

import { fileCountRatchet } from "#scripts/registry-ratchet/file-counts.ts";
import { collectGateFiles } from "#scripts/walk-files.ts";
import { countLines, findIssues, LINE_LIMIT } from "./rules.ts";

/** The lines of a file over the limit, or zero for a file at or under it. */
const linesOverLimit = (_file: string, content: string): number => {
  const lines = countLines(content);
  return lines > LINE_LIMIT ? lines : 0;
};

/** Check every source file for a file over the limit, against the accepted
 * list. */
export const fileLengthRatchet = fileCountRatchet({
  collect: collectGateFiles,
  countOf: linesOverLimit,
  name: "file-lengths",
  rule: (file, content, accepted) =>
    findIssues(file, content, LINE_LIMIT, accepted),
});

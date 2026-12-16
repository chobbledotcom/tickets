/**
 * Keep code and test files near the 400-line aim, under the 500-line limit.
 *
 * The "Keep code and test files under ~400 lines" rule in AGENTS.md aims at
 * 400 lines and enforces 500. A small edit that pushes a file slightly over
 * the aim owes a splitting issue, not an in-branch split, while any file past
 * the limit fails the check. Biome's hard 1,000-line ceiling stays the
 * backstop.
 */

import type { PerFileFinding } from "#scripts/check-runner.ts";

/** The enforced ceiling. A file over it must be split. The 400-line aim is
 * AGENTS.md policy, carried by splitting issues rather than this gate. */
export const LINE_LIMIT = 500;

/** The lines one file's content holds. A final newline ends the last line
 * rather than starting an empty one, the way a person counts them. */
export const countLines = (content: string): number => {
  const lines = content.split("\n");
  return lines.at(-1) === "" ? lines.length - 1 : lines.length;
};

/** Whether `content` sits past `limit`. */
export const findIssues = (
  _file: string,
  content: string,
  limit = LINE_LIMIT,
): PerFileFinding[] => {
  const lines = countLines(content);
  if (lines <= limit) return [];
  return [
    {
      fix: "split the file",
      line: 1,
      problem: `holds ${lines} lines, over the ${limit}-line limit`,
      rule: "over-limit",
    },
  ];
};

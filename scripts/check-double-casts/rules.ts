/**
 * No `as unknown as`.
 *
 * Parse and validate at the boundary, or narrow. Any `as unknown as` cast
 * erases the compiler's type evidence and fails this check with no exceptions.
 */

import { byLine } from "#scripts/check-report.ts";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import { lineColumnAt } from "#scripts/line-column.ts";
import { parseProgram } from "#scripts/parse-program.ts";
import { walkNodes } from "#scripts/walk-nodes.ts";

/** Whether one `as` expression casts through `unknown` onto another cast. */
const isUnknownDoubleCast = (node: Record<string, unknown>): boolean => {
  if (node.type !== "TSAsExpression") return false;
  const inner = node.expression as Record<string, unknown> | undefined;
  if (inner?.type !== "TSAsExpression") return false;
  return (
    (inner.typeAnnotation as Record<string, unknown> | undefined)?.type ===
    "TSUnknownKeyword"
  );
};

/** Every `as unknown as` cast in one file's content, in source order. */
const collectCasts = (file: string, content: string): number[] => {
  const starts: number[] = [];
  walkNodes(parseProgram(file, content), (node) => {
    if (isUnknownDoubleCast(node)) starts.push(node.start as number);
  });
  return starts.sort((left, right) => left - right);
};

/** Every `as unknown as` cast one file's content holds, in line order. */
export const findIssues = (file: string, content: string): PerFileFinding[] =>
  collectCasts(file, content)
    .map((start) => ({
      fix: "narrow or parse the value instead of casting through unknown",
      line: lineColumnAt(content, start).line,
      problem:
        "`as unknown as` casts through unknown, so nothing checks the shape",
      rule: "double-cast",
    }))
    .sort(byLine);

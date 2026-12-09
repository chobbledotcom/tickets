/**
 * No `as unknown as`.
 *
 * Parse and validate at the boundary, or narrow. Any `as unknown as` cast
 * erases the compiler's type evidence and fails this check with no exceptions.
 */

import { nodeRule } from "#scripts/node-rule.ts";
import type { ProgramNode } from "#scripts/walk-nodes.ts";

/** Whether one `as` expression casts through `unknown` onto another cast. */
const isUnknownDoubleCast = (node: ProgramNode): boolean => {
  if (node.type !== "TSAsExpression") return false;
  const inner = node.expression as ProgramNode | undefined;
  if (inner?.type !== "TSAsExpression") return false;
  return (
    (inner.typeAnnotation as ProgramNode | undefined)?.type ===
    "TSUnknownKeyword"
  );
};

/** Every `as unknown as` cast one file's content holds, in line order. */
export const findIssues = nodeRule(isUnknownDoubleCast, {
  fix: "narrow or parse the value instead of casting through unknown",
  problem: "`as unknown as` casts through unknown, so nothing checks the shape",
  rule: "double-cast",
});

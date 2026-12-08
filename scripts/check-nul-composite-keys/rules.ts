/**
 * No NUL-delimited composite keys in template literals.
 *
 * Joining strings with `\0` (or `\x00` / `\u0000`) to build a map or cache key
 * silently collides when an input carries NUL. Use a nested `Map`
 * (`groupToNestedMap`) or `JSON.stringify([a, b])` instead.
 */

import { nodeRule } from "#scripts/node-rule.ts";
import type { ProgramNode } from "#scripts/walk-nodes.ts";

type QuasiNode = {
  value: { cooked: string | null };
};

/** Whether a template literal interpolates expressions around a NUL byte. */
const isNulTemplate = (node: ProgramNode): boolean => {
  if (node.type !== "TemplateLiteral") return false;
  const expressions = node.expressions as unknown[];
  if (expressions.length === 0) return false;
  const quasis = node.quasis as QuasiNode[];
  return quasis.some((quasi) => Boolean(quasi.value.cooked?.includes("\0")));
};

/** Every NUL-delimited template literal in one file's content, in line order. */
export const findIssues = nodeRule(isNulTemplate, {
  fix: "use a nested Map (groupToNestedMap) or JSON.stringify([a, b]) instead of a NUL delimiter",
  problem:
    "template literal joins interpolated values with a NUL delimiter, which collides on inputs containing NUL",
  rule: "nul-composite-key",
});

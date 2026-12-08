/**
 * Shared builder for per-file AST checks that report every matching node with
 * one fixed finding message. Keeps every AST rule in `scripts/check-*` flat
 * and free of duplicated walk/sort boilerplate.
 */

import { byLine } from "#scripts/check-report.ts";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import { lineColumnAt } from "#scripts/line-column.ts";
import { parseProgram } from "#scripts/parse-program.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";

/** Property name of a non-computed member expression (`obj.prop`), or null. */
export const memberPropertyName = (node: ProgramNode): string | null => {
  if (node.type !== "MemberExpression" || node.computed === true) return null;
  const prop = node.property as ProgramNode;
  return prop.type === "Identifier" ? (prop.name as string) : null;
};

/** Whether `node` is a static member call like `Map.groupBy(...)` or `JSON.parse(...)`. */
export const isStaticMemberCall =
  (objectName: string, methodName: string) =>
  (node: ProgramNode): boolean => {
    if (node.type !== "CallExpression") return false;
    const callee = node.callee as ProgramNode;
    if (memberPropertyName(callee) !== methodName) return false;
    const object = callee.object as ProgramNode;
    return object.type === "Identifier" && object.name === objectName;
  };

/** Node types that introduce a nested function scope. */
export const FUNCTION_NODE_TYPES = new Set([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
]);

/** Whether `node` opens a nested function scope. */
export const isNestedFunction = (node: ProgramNode): boolean =>
  FUNCTION_NODE_TYPES.has(node.type as string);

/** Build a per-file AST rule from a position collector and its finding copy. */
export const positionsRule =
  (
    collectStarts: (file: string, content: string) => number[],
    copy: Omit<PerFileFinding, "line">,
  ) =>
  (file: string, content: string): PerFileFinding[] =>
    collectStarts(file, content)
      .map((start) => ({ ...copy, line: lineColumnAt(content, start).line }))
      .toSorted(byLine);

/** Build a per-file AST rule from a node predicate and its finding copy. */
export const nodeRule = (
  matches: (node: ProgramNode) => boolean,
  copy: Omit<PerFileFinding, "line">,
): ((file: string, content: string) => PerFileFinding[]) =>
  positionsRule(
    (file, content) =>
      [...nodesOf(parseProgram(file, content))]
        .filter(matches)
        .map((node) => node.start as number),
    copy,
  );

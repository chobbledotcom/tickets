/**
 * Shared builder for per-file AST checks that report every matching node with
 * one fixed finding message. Keeps every AST rule in `scripts/check-*` flat
 * and free of duplicated walk/sort boilerplate.
 */

import { byLine } from "#scripts/check-report.ts";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import { evaluateIgnoreMarkers } from "#scripts/ignore-markers.ts";
import { lineAt } from "#scripts/line-column.ts";
import { parseModule, parseProgram } from "#scripts/parse-program.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";

const PATTERN_READERS: Record<string, (node: ProgramNode) => string[]> = {
  ArrayPattern: (node) =>
    (node.elements as (ProgramNode | null)[]).flatMap(patternNames),
  AssignmentPattern: (node) => patternNames(node.left as ProgramNode),
  Identifier: (node) => [node.name as string],
  ObjectPattern: (node) =>
    (node.properties as ProgramNode[]).flatMap((prop) =>
      patternNames(
        (prop.type === "RestElement"
          ? prop.argument
          : prop.value) as ProgramNode,
      ),
    ),
  RestElement: (node) => patternNames(node.argument as ProgramNode),
};

/** Extract all bound identifier names from a parameter or destructuring pattern. */
export const patternNames = (
  pattern: ProgramNode | null | undefined,
): string[] => {
  const reader = pattern ? PATTERN_READERS[pattern.type as string] : undefined;
  return reader && pattern ? reader(pattern) : [];
};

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

/** Whether `node` is a function expression (`() => ...` or `function(...) {}`). */
export const isFunctionExpression = <Node extends { type?: unknown }>(
  node: Node,
): node is Node & {
  type: "ArrowFunctionExpression" | "FunctionExpression";
} =>
  node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression";

/** Build a per-file rule from offending byte offsets, optionally filtering
 * lines covered by `// <markerPrefix>: <reason>` markers. */
export const positionsRule =
  (
    collectStarts: (file: string, content: string) => readonly number[],
    copy: Omit<PerFileFinding, "line">,
    markerPrefix?: string,
  ) =>
  (file: string, content: string): PerFileFinding[] => {
    const starts = collectStarts(file, content);
    if (!markerPrefix) {
      return starts
        .map((start) => ({ ...copy, line: lineAt(content, start) }))
        .toSorted(byLine);
    }
    const { comments } = parseModule(file, content);
    const lines = [...new Set(starts.map((start) => lineAt(content, start)))];
    const { coveredLines, markerProblems } = evaluateIgnoreMarkers(
      markerPrefix,
      content,
      comments,
      new Set(lines),
    );
    return [
      ...lines
        .filter((line) => !coveredLines.has(line))
        .map((line) => ({ ...copy, line })),
      ...markerProblems,
    ].toSorted(byLine);
  };

/** Build a per-file AST rule from a node predicate and its finding copy. */
export const nodeRule = (
  matches: (node: ProgramNode) => boolean,
  copy: Omit<PerFileFinding, "line">,
): ((file: string, content: string) => PerFileFinding[]) =>
  positionsRule(
    (file, content) =>
      nodesOf(parseProgram(file, content))
        .filter(matches)
        .map((node) => node.start as number),
    copy,
  );

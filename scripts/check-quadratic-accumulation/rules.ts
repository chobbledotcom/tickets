/**
 * No hidden O(n^2) collection accumulation inside `.reduce()` or `lazyRef`.
 *
 * Biome's `noAccumulatingSpread` catches bare `[...acc, x]`, but misses
 * property spreads (`[...state.items, x]`), destructured accumulators,
 * `new Map([...acc, ...])`, `new Set([...state.seen, ...])`, `acc.concat(...)`,
 * async `reduce` accumulators (`const acc = await pending`), and `lazyRef`
 * setters rebuilding a collection on every write.
 */

import {
  isNestedFunction,
  memberPropertyName,
  positionsRule,
} from "#scripts/node-rule.ts";
import { parseProgram } from "#scripts/parse-program.ts";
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
const patternNames = (pattern: ProgramNode | null | undefined): string[] => {
  const reader = pattern ? PATTERN_READERS[pattern.type as string] : undefined;
  return reader && pattern ? reader(pattern) : [];
};

/* jscpd:ignore-start -- static data, not code */
const UNWRAP_FIELD: Record<string, string> = {
  AwaitExpression: "argument",
  CallExpression: "callee",
  ChainExpression: "expression",
  MemberExpression: "object",
  ParenthesizedExpression: "expression",
  TSAsExpression: "expression",
  TSNonNullExpression: "expression",
};
/* jscpd:ignore-end */

/** Root identifier name of an expression like `acc`, `acc.items`, `getX()`. */
const rootIdentifier = (
  expr: ProgramNode | null | undefined,
): string | null => {
  if (!expr) return null;
  if (expr.type === "Identifier") return expr.name as string;
  const field = UNWRAP_FIELD[expr.type as string];
  return field ? rootIdentifier(expr[field] as ProgramNode) : null;
};

/** VariableDeclarator nodes within `root`, optionally skipping nested functions. */
const declaratorsOf = (
  root: unknown,
  skip?: (node: ProgramNode) => boolean,
): ProgramNode[] =>
  [...nodesOf(root, skip)].filter((node) => node.type === "VariableDeclarator");

/** Whether `node` is a `.reduce(...)`, `.reduceRight(...)`, or `reduce(...)` call. */
const reduceCallbackOf = (node: ProgramNode): ProgramNode | null => {
  if (node.type !== "CallExpression") return null;
  const callee = node.callee as ProgramNode;
  const method = memberPropertyName(callee);
  const isReduceCall =
    (callee.type === "Identifier" && callee.name === "reduce") ||
    method === "reduce" ||
    method === "reduceRight";
  if (!isReduceCall) return null;
  const firstArg = (node.arguments as ProgramNode[])[0];
  return firstArg &&
    (firstArg.type === "ArrowFunctionExpression" ||
      firstArg.type === "FunctionExpression")
    ? firstArg
    : null;
};

const isTracked = (
  tracked: ReadonlySet<string>,
  expr: ProgramNode | null | undefined,
): boolean => {
  const root = rootIdentifier(expr);
  return root !== null && tracked.has(root);
};

/** Names derived from `baseNames` via `const x = acc` or `const x = await pending`. */
const derivedNames = (
  scopeRoot: unknown,
  baseNames: ReadonlySet<string>,
  descendFunctions = false,
): Set<string> => {
  const skip = descendFunctions ? undefined : isNestedFunction;
  const extra = declaratorsOf(scopeRoot, skip).flatMap((decl) =>
    isTracked(baseNames, decl.init as ProgramNode | null | undefined)
      ? patternNames(decl.id as ProgramNode)
      : [],
  );
  return new Set([...baseNames, ...extra]);
};

/** Whether an AST node inside a scope copies a collection rooted in `tracked`. */
const isQuadraticCopy =
  (tracked: ReadonlySet<string>) =>
  (node: ProgramNode): boolean => {
    if (node.type === "ArrayExpression") {
      return (node.elements as (ProgramNode | null)[]).some(
        (el) =>
          el?.type === "SpreadElement" &&
          isTracked(tracked, el.argument as ProgramNode),
      );
    }
    if (node.type === "CallExpression") {
      const callee = node.callee as ProgramNode;
      if (memberPropertyName(callee) === "concat") {
        return isTracked(tracked, callee.object as ProgramNode);
      }
    }
    return false;
  };

/** Offsets of quadratic copies within `root` (without crossing nested functions). */
const quadraticStartsIn = (
  root: unknown,
  tracked: ReadonlySet<string>,
): number[] =>
  [...nodesOf(root, isNestedFunction)]
    .filter(isQuadraticCopy(tracked))
    .map((node) => node.start as number);

/** Collect quadratic copies inside one `.reduce()` callback. */
const reduceCopyStarts = (callback: ProgramNode): number[] => {
  const firstParam = (callback.params as ProgramNode[])[0];
  const initial = new Set(patternNames(firstParam));
  if (initial.size === 0) return [];
  return quadraticStartsIn(callback.body, derivedNames(callback.body, initial));
};

/** Collect `[getX, setX] = lazyRef(...)` pairs in a program. */
const lazyRefPairs = (
  program: unknown,
): readonly { getter: string; setter: string }[] =>
  declaratorsOf(program).flatMap((decl) => {
    const init = decl.init as ProgramNode | null | undefined;
    if (init?.type !== "CallExpression") return [];
    const callee = init.callee as ProgramNode;
    if (callee.type !== "Identifier" || callee.name !== "lazyRef") return [];
    const id = decl.id as ProgramNode;
    if (id.type !== "ArrayPattern") return [];
    const [first, second] = id.elements as (ProgramNode | null)[];
    if (first?.type !== "Identifier" || second?.type !== "Identifier") {
      return [];
    }
    return [{ getter: first.name as string, setter: second.name as string }];
  });

/** Collect quadratic collection copies passed into `lazyRef` setters. */
const lazyRefCopyStarts = (program: unknown): number[] =>
  lazyRefPairs(program).flatMap(({ getter, setter }) => {
    const tracked = derivedNames(program, new Set([getter]), true);
    return [...nodesOf(program)]
      .filter(
        (node) =>
          node.type === "CallExpression" &&
          (node.callee as ProgramNode).type === "Identifier" &&
          (node.callee as ProgramNode).name === setter,
      )
      .flatMap((call) => quadraticStartsIn(call.arguments, tracked));
  });

const collectQuadraticStarts = (file: string, content: string): number[] => {
  const program = parseProgram(file, content);
  const fromReduce = [...nodesOf(program)].flatMap((node) => {
    const callback = reduceCallbackOf(node);
    return callback ? reduceCopyStarts(callback) : [];
  });
  return [...new Set([...fromReduce, ...lazyRefCopyStarts(program)])];
};

/** Every hidden O(n^2) collection copy in one file, in line order. */
export const findIssues = positionsRule(collectQuadraticStarts, {
  fix: "build the collection in O(n) (Map.groupBy, flatMap, mapSequential, or a local builder) instead of copying on each step",
  problem:
    "copies an accumulated collection on every step (O(n^2) time and allocations)",
  rule: "quadratic-accumulation",
});

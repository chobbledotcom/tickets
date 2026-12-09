// effects: pure
/**
 * No unmarked self-recursive functions in `src/`.
 *
 * Self-recursion over variable-length inputs (especially `[first, ...rest]`
 * slice recursion or linear scans) risks stack overflow and O(n^2) copies.
 * Replace linear recursion with an iterative helper (`repeatUntil`,
 * `mapSequential`, or a loop), or mark genuinely bounded recursion (such as
 * fixed-depth tree walks or exponential doubling) with
 * `// recursion-ignore: <reason of three words or more>`.
 */

import {
  isNestedFunction,
  patternNames,
  positionsRule,
} from "#scripts/node-rule.ts";
import { parseProgram } from "#scripts/parse-program.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";

/** One named function binding and its AST body. */
interface NamedFunction {
  body: ProgramNode;
  name: string;
}

const WRAPPER_EXPR_TYPES: ReadonlySet<string> = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
]);

/** Unwrap parentheses and type assertions around a function expression. */
const unwrapFunction = (
  expr: ProgramNode | null | undefined,
): ProgramNode | null => {
  if (!expr) return null;
  if (WRAPPER_EXPR_TYPES.has(expr.type as string)) {
    return unwrapFunction(expr.expression as ProgramNode);
  }
  return isNestedFunction(expr) ? expr : null;
};

/** Extract `{ name, body }` when `node` binds a named function. */
const namedFunctionOf = (node: ProgramNode): NamedFunction | null => {
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression"
  ) {
    const id = node.id as ProgramNode | null;
    if (id?.type === "Identifier" && node.body) {
      return { body: node.body as ProgramNode, name: id.name as string };
    }
    return null;
  }
  if (node.type === "VariableDeclarator") {
    const id = node.id as ProgramNode;
    const fn = unwrapFunction(node.init as ProgramNode | null);
    if (id.type === "Identifier" && fn?.body) {
      return { body: fn.body as ProgramNode, name: id.name as string };
    }
  }
  return null;
};

/** Whether a nested function node shadows `name` via its own name or parameters. */
const functionShadows = (node: ProgramNode, name: string): boolean => {
  const id = node.id as ProgramNode | null | undefined;
  if (id?.type === "Identifier" && id.name === name) return true;
  const params = node.params as ProgramNode[];
  return params.some((param) => patternNames(param).includes(name));
};

/** Whether a block statement declares a binding named `name` directly. */
const blockShadows = (block: ProgramNode, name: string): boolean =>
  (block.body as ProgramNode[]).some((stmt) => {
    if (stmt.type === "FunctionDeclaration") {
      const id = stmt.id as ProgramNode | null;
      return id?.type === "Identifier" && id.name === name;
    }
    if (stmt.type === "VariableDeclaration") {
      return (stmt.declarations as ProgramNode[]).some((decl) =>
        patternNames(decl.id as ProgramNode).includes(name),
      );
    }
    return false;
  });

/** Predicate skipping subtrees where `name` is shadowed by an inner binding. */
const shadowsName =
  (name: string) =>
  (node: ProgramNode): boolean =>
    (isNestedFunction(node) && functionShadows(node, name)) ||
    (node.type === "BlockStatement" && blockShadows(node, name));

/** Byte offsets of self-recursive calls inside one named function. */
const recursiveCallsOf = ({ body, name }: NamedFunction): number[] =>
  [...nodesOf(body, shadowsName(name))].flatMap((node) => {
    if (node.type !== "CallExpression") return [];
    const callee = node.callee as ProgramNode;
    return callee.type === "Identifier" && callee.name === name
      ? [node.start as number]
      : [];
  });

/** Collect byte offsets of every self-recursive call in one file. */
const recursiveCallStarts = (file: string, content: string): number[] =>
  [...nodesOf(parseProgram(file, content))].flatMap((node) => {
    const fn = namedFunctionOf(node);
    return fn ? recursiveCallsOf(fn) : [];
  });

/** Find unmarked self-recursive calls and invalid `recursion-ignore` markers. */
export const findIssues = positionsRule(
  recursiveCallStarts,
  {
    fix: "use an iterative helper (repeatUntil, mapSequential, or a loop), or mark bounded recursion with // recursion-ignore: <reason>",
    problem:
      "self-recursive call risks stack overflow or quadratic slice copies on large inputs",
    rule: "unbounded-recursion",
  },
  "recursion-ignore",
);

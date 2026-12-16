/**
 * Mutation generation over oxc-parser ASTs.
 * Emits operator, unary, update, literal, control-flow, ternary, and statement
 * removal mutants using UTF-16 source spans.
 */

import type {
  AssignmentExpression,
  AssignmentTarget,
  BinaryExpression,
  ConditionalExpression,
  Expression,
  ExpressionStatement,
  LogicalExpression,
  Node,
  PrivateIdentifier,
  PrivateInExpression,
  ReturnStatement,
  Span,
  UnaryExpression,
  UpdateExpression,
} from "npm:oxc-parser@0.132.0";
import { basename } from "@std/path";
import { flatMap, unique } from "#fp";
import { lineColumnAt } from "#scripts/line-column.ts";
import { parseProgram } from "#scripts/parse-program.ts";
import { requireValue } from "#shared/required-value.ts";
import { anchorMutants } from "./anchor.ts";
import {
  assignmentOperators,
  assignmentOperatorsExhaustive,
  binaryOperators,
  binaryOperatorsExhaustive,
  logicalOperators,
  logicalOperatorsExhaustive,
  type OperatorTable,
} from "./operators.ts";

/**
 * A single mutation: splice `replacement` (default: `newOperator`) into the
 * source span [start, end). `operator`/`newOperator` are the human-readable
 * before → after shown in the report.
 */
export interface Mutant extends RawMutant {
  /** What this mutant sits inside, named so it survives an edit elsewhere in
   * the file — see anchor.ts. Line and column still say where it is today; the
   * anchor is what the equivalent-mutant registry records. */
  anchor: string;
}

/** A mutant before it has been told what it sits inside. The generators build
 * these; `generateMutants` anchors them on the way out. */
interface RawMutant {
  column: number;
  end: number;
  line: number;
  newOperator: string;
  operator: string;
  replacement?: string;
  start: number;
}

/** Build a mutant for the span [start, end), resolving its line/column. */
const spanMutant = (
  content: string,
  start: number,
  end: number,
  operator: string,
  newOperator: string,
  replacement?: string,
): RawMutant => {
  const { column, line } = lineColumnAt(content, start);
  const base = { column, end, line, newOperator, operator, start };
  return replacement === undefined ? base : { ...base, replacement };
};

/** Whitespace-collapsed source of [start, end), truncated to ~40 chars. */
const clippedText = (content: string, start: number, end: number): string => {
  const text = content.slice(start, end).replace(/\s+/g, " ").trim();
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
};

// --- Binary / logical / assignment operators -----------------------------

type OperatorNode =
  | AssignmentExpression
  | BinaryExpression
  | LogicalExpression
  | PrivateInExpression;

const MUTABLE_NODES: Record<
  OperatorNode["type"],
  readonly [OperatorTable, OperatorTable]
> = {
  AssignmentExpression: [assignmentOperators, assignmentOperatorsExhaustive],
  BinaryExpression: [binaryOperators, binaryOperatorsExhaustive],
  LogicalExpression: [logicalOperators, logicalOperatorsExhaustive],
};

/** Syntactically provable equivalent operator mutations. */
const EQUIVALENT_FALLBACK_TYPES = new Set([
  "ArrayExpression",
  "ArrowFunctionExpression",
  "FunctionExpression",
  "NewExpression",
  "ObjectExpression",
]);
const FRESH_DOM_TEXT_PROPS = new Set(["className", "innerHTML", "textContent"]);

const unwrapParens = (node: Expression): Expression =>
  node.type === "ParenthesizedExpression"
    ? unwrapParens(node.expression)
    : node;

const isEquivalentOperatorSwap = (
  left: AssignmentTarget | Expression | PrivateIdentifier,
  operator: string,
  newOperator: string,
  rawRight: Expression,
): boolean => {
  if (operator === "??" && newOperator === "||") {
    const right = unwrapParens(rawRight);
    if (right.type === "Literal") {
      return right.value === "" || right.value === 0 || right.value === false;
    }
    return EQUIVALENT_FALLBACK_TYPES.has(right.type);
  }
  return (
    operator === "=" &&
    newOperator === "+=" &&
    left.type === "MemberExpression" &&
    left.property.type === "Identifier" &&
    FRESH_DOM_TEXT_PROPS.has(left.property.name)
  );
};

const operatorMutants = (
  node: OperatorNode,
  content: string,
  exhaustive: boolean,
): RawMutant[] => {
  const { left, operator, right, type } = node;
  const table = MUTABLE_NODES[type][exhaustive ? 1 : 0];
  return requireValue(table[operator], `Unknown operator: ${operator}`)
    .filter(
      (newOperator) =>
        !isEquivalentOperatorSwap(left, operator, newOperator, right),
    )
    .map((newOperator) =>
      spanMutant(content, left.end, right.start, operator, newOperator),
    );
};

// --- Unary / update operators: `!x → x`, `-x ↔ +x`, `i++ ↔ i--` ----------

const UNARY_MUTATIONS: Record<
  string,
  ReadonlyArray<{ newOperator: string; replacement: string }>
> = {
  "-": [{ newOperator: "+", replacement: "+" }],
  "!": [{ newOperator: "∅", replacement: "" }],
  "+": [{ newOperator: "-", replacement: "-" }],
};

/** Mutants that replace the operator token sitting beside a node's argument —
 * before it for a prefix operator (`!x`, `++i`), after it for a postfix one
 * (`i++`). Shared by the unary and update mutators, which only differ in
 * which replacements they swap in. */
const argumentOperatorMutants = (
  node: UnaryExpression | UpdateExpression,
  content: string,
  swaps: ReadonlyArray<{ newOperator: string; replacement: string }>,
): RawMutant[] => {
  const { argument, end, operator, prefix, start } = node;
  // Prefix occupies [node.start, argument.start); postfix [argument.end, node.end).
  const [opStart, opEnd] = prefix
    ? [start, argument.start]
    : [argument.end, end];
  return swaps.map((m) =>
    spanMutant(content, opStart, opEnd, operator, m.newOperator, m.replacement),
  );
};

const unaryMutants = (node: UnaryExpression, content: string): RawMutant[] =>
  argumentOperatorMutants(
    node,
    content,
    // No entry means "no sensible mutation for this operator" — the documented
    // default for the unary operators we don't flip (typeof/void/delete/~), not
    // a swallowed missing value.
    UNARY_MUTATIONS[node.operator] ?? [],
  );

const updateMutants = (
  node: UpdateExpression,
  content: string,
): RawMutant[] => {
  const flipped = node.operator === "++" ? "--" : "++";
  return argumentOperatorMutants(node, content, [
    { newOperator: flipped, replacement: flipped },
  ]);
};

// --- Runtime literals: booleans, strings, and numbers --------------------

type LiteralNode = Extract<Node, { type: "Literal" }>;

const stringReplacements = (value: string, exhaustive: boolean): string[] =>
  value === ""
    ? ['"mutated"']
    : ['""', ...(exhaustive ? [JSON.stringify(`${value} mutated`)] : [])];

const numberReplacements = (value: number, exhaustive: boolean): string[] => {
  const defaultValue = value === 0 ? 1 : 0;
  return [
    defaultValue,
    ...(exhaustive ? [value + 1, value - 1, -value] : []),
  ].map((n) => String(n));
};

const literalReplacements = (
  value: LiteralNode["value"],
  exhaustive: boolean,
): string[] => {
  if (typeof value === "boolean") return [String(!value)];
  if (typeof value === "number") return numberReplacements(value, exhaustive);
  if (typeof value === "string") return stringReplacements(value, exhaustive);
  return [];
};

const literalMutants = (
  node: LiteralNode,
  content: string,
  exhaustive: boolean,
): RawMutant[] => {
  const { end, start, value } = node;
  const current = content.slice(start, end);
  return unique(literalReplacements(value, exhaustive))
    .filter((replacement) => replacement !== current)
    .map((replacement) =>
      spanMutant(content, start, end, String(value), replacement, replacement),
    );
};

// --- Statement removals ----------------------------------------------------

/** Replace the whole statement with an empty one — valid even as a braceless
 * if/for/while body. Used directly for throw/break/continue, and via
 * {@link statementRemovalMutants} for side-effect expression statements. */
const statementRemoval = (node: Span, content: string): RawMutant[] => {
  const { end, start } = node;
  return [
    spanMutant(
      content,
      start,
      end,
      clippedText(content, start, end),
      "(removed)",
      ";",
    ),
  ];
};

// Side-effect statement removal: `await persist(x); → ;`

const REMOVABLE_EXPRESSIONS = new Set(["AwaitExpression", "CallExpression"]);

const statementRemovalMutants = (
  node: ExpressionStatement,
  content: string,
): RawMutant[] =>
  REMOVABLE_EXPRESSIONS.has(node.expression.type)
    ? statementRemoval(node, content)
    : [];

// --- Control-flow removals ------------------------------------------------

const returnMutants = (node: ReturnStatement, content: string): RawMutant[] => {
  const { argument } = node;
  if (!argument) return [];
  return [
    spanMutant(
      content,
      argument.start,
      argument.end,
      `return ${clippedText(content, argument.start, argument.end)}`,
      "return undefined",
      "undefined",
    ),
  ];
};

const conditionalMutants = (
  node: ConditionalExpression,
  content: string,
  exhaustive: boolean,
): RawMutant[] => {
  const { alternate, consequent, end, start } = node;
  const consequentText = content.slice(consequent.start, consequent.end);
  const alternateText = content.slice(alternate.start, alternate.end);
  return [
    spanMutant(
      content,
      consequent.start,
      alternate.end,
      "?:",
      "arms swapped",
      `${alternateText} : ${consequentText}`,
    ),
    ...(exhaustive
      ? [
          spanMutant(
            content,
            start,
            end,
            "?:",
            "consequent only",
            consequentText,
          ),
          spanMutant(
            content,
            start,
            end,
            "?:",
            "alternate only",
            alternateText,
          ),
        ]
      : []),
  ];
};

// --- Dispatch + entry point ----------------------------------------------

const mutantsForNode =
  (content: string, exhaustive: boolean) =>
  (node: Node): RawMutant[] => {
    switch (node.type) {
      case "AssignmentExpression":
      case "BinaryExpression":
      case "LogicalExpression":
        return operatorMutants(node, content, exhaustive);
      case "UnaryExpression":
        return unaryMutants(node, content);
      case "UpdateExpression":
        return updateMutants(node, content);
      case "Literal":
        return literalMutants(node, content, exhaustive);
      case "ExpressionStatement":
        return statementRemovalMutants(node, content);
      case "ReturnStatement":
        return returnMutants(node, content);
      case "ThrowStatement":
      case "BreakStatement":
      case "ContinueStatement":
        return statementRemoval(node, content);
      case "ConditionalExpression":
        return conditionalMutants(node, content, exhaustive);
      default:
        return [];
    }
  };

/**
 * Fields whose value is not runtime code. Crossing one enters a non-runtime
 * context, and nothing below it is worth mutating. Keying on the field (not the
 * node's type) means runtime code carried by TS-prefixed nodes is still mutated
 * — e.g. `enum E { A = 1 + 2 }`, `constructor(private x = build())`, and the
 * operand of `x as T`.
 */
const NON_RUNTIME_FIELDS = new Set([
  "returnType",
  "source",
  "superTypeArguments",
  "typeAnnotation",
  "typeArguments",
  "typeParameters",
]);

interface AstChild {
  inNonRuntime: boolean;
  node: object;
}

/** Enumerate child AST objects while carrying the runtime context of the field
 * that contains each child. Primitive parser metadata is not part of the tree. */
function* childrenOf(node: object, inNonRuntime: boolean): Generator<AstChild> {
  for (const [key, value] of Object.entries(node)) {
    const childInNonRuntime = inNonRuntime || NON_RUNTIME_FIELDS.has(key);
    const children = Array.isArray(value) ? value : [value];
    for (const child of children) {
      if (child && typeof child === "object") {
        yield { inNonRuntime: childInNonRuntime, node: child };
      }
    }
  }
}

const isAstNode = (value: object): value is Node =>
  typeof Reflect.get(value, "type") === "string";

/**
 * Depth-first stream of every typed node, tagged with whether it sits inside a
 * non-runtime context. Types are erased at runtime, module specifiers are load
 * wiring rather than application behavior, and `declare` statements are
 * ambient (erased) declarations, so those nodes are skipped. Array elisions
 * (`const [, year] = parts`) appear as `null` children, which `childrenOf`
 * drops before recursion.
 */
function* walk(
  node: object,
  inNonRuntime = false,
): Generator<{ inNonRuntime: boolean; node: Node }> {
  const nonRuntime = inNonRuntime || Reflect.get(node, "declare") === true;
  if (isAstNode(node)) {
    yield { inNonRuntime: nonRuntime, node };
  }
  for (const child of childrenOf(node, nonRuntime)) {
    yield* walk(child.node, child.inNonRuntime);
  }
}

/**
 * Generate every mutant for a source file's contents. Declaration files are
 * entirely ambient — erased at runtime, run with `--no-check` — so no test can
 * observe a mutation to one; they yield no mutants rather than false survivors.
 */
export const generateMutants = (
  content: string,
  filePath: string,
  exhaustive: boolean,
): Mutant[] => {
  if (filePath.endsWith(".d.ts")) return [];
  const fileName = basename(filePath);
  const program = parseProgram(fileName, content);
  const mutate = mutantsForNode(content, exhaustive);
  const raw = flatMap((entry: { inNonRuntime: boolean; node: Node }) =>
    entry.inNonRuntime ? [] : mutate(entry.node),
  )([...walk(program)]);
  return anchorMutants(program, content, raw);
};

/** Apply a mutant to the original source, returning the mutated source. */
export const applyMutant = (content: string, mutant: Mutant): string => {
  const replacement = mutant.replacement ?? mutant.newOperator;
  return `${content.slice(0, mutant.start)} ${replacement} ${content.slice(
    mutant.end,
  )}`;
};

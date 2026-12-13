/**
 * No parser result holds a sentence, and no template prints a raw error.
 *
 * A parser that returns a hand-written sentence lets a page print the words of
 * the API. A fault (`paramFault`) holds a code and a rule. The API writes its
 * sentence with `apiFaultText`, and a page writes its own from the code. A
 * refusal that names no parameter uses `refuse`, whose type is a closed set of
 * codes. A page sentence comes from `t`.
 *
 * The rules:
 *
 * - `errorResult` takes no string or template literal. Use `paramFault`,
 *   `t`, or `refuse`.
 * - `refuse` takes no literal that reads as a sentence.
 * - A hand-written `{ ok: false, error: "<sentence>" }` is the same fault.
 * - `ErrorAlert` and `ErrorNote` take no bare `error` or `message` value. Word
 *   it with `t` or the page's own function first.
 *
 * A site that must stay takes `// result-sentences-ignore: <reason>` on its
 * line or on the line above.
 */

import { byLine } from "#scripts/check-report.ts";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import { evaluateIgnoreMarkers } from "#scripts/ignore-markers.ts";
import { lineColumnAt } from "#scripts/line-column.ts";
import { parseModule } from "#scripts/parse-program.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";

/** The marker that keeps one site, with its reason. */
export const MARKER = "result-sentences-ignore";

/** The error boxes that a template must word. */
const ERROR_BOXES = new Set(["ErrorAlert", "ErrorNote"]);

/** The value names that hold a whole message with no wording step. */
const RAW_MESSAGE_NAMES = new Set(["error", "message"]);

const RESULT_SENTENCE = "result-sentence";
const RAW_RENDER = "raw-error-render";

/** One finding before its line is known. */
type Found = {
  readonly fix: string;
  readonly problem: string;
  readonly rule: string;
  readonly start: number;
};

/** The expression inside a type wrapper, such as `"x" as const`. */
const unwrap = (node: ProgramNode | undefined): ProgramNode | undefined =>
  node !== undefined &&
  [
    "ParenthesizedExpression",
    "TSAsExpression",
    "TSSatisfiesExpression",
  ].includes(node.type as string)
    ? unwrap(node.expression as ProgramNode)
    : node;

/** The text of a string literal or a template literal, or null. */
const literalText = (node: ProgramNode | undefined): string | null => {
  const expression = unwrap(node);
  if (expression === undefined) return null;
  if (expression.type === "Literal" && typeof expression.value === "string") {
    return expression.value;
  }
  if (expression.type !== "TemplateLiteral") return null;
  return (expression.quasis as ProgramNode[])
    .map((quasi) => {
      const value = quasi.value as { cooked?: string | null };
      return value.cooked ?? "";
    })
    .join("");
};

/** Whether text reads as a sentence or phrase, not one code. */
const readsAsSentence = (node: ProgramNode | undefined): boolean => {
  const text = literalText(node);
  return text !== null && /\s/.test(text.trim());
};

/** The name a call names, or null. */
const calledName = (node: ProgramNode): string | null =>
  node.type === "CallExpression" &&
  (node.callee as ProgramNode).type === "Identifier"
    ? ((node.callee as ProgramNode).name as string)
    : null;

/** One argument of a call, or undefined. */
const argumentOf = (node: ProgramNode): ProgramNode | undefined =>
  (node.arguments as ProgramNode[])[0];

/** Whether a node names a value with no wording step. */
const isRawMessageValue = (node: ProgramNode): boolean => {
  if (node.type === "Identifier") {
    return RAW_MESSAGE_NAMES.has(node.name as string);
  }
  return (
    node.type === "MemberExpression" &&
    node.computed !== true &&
    RAW_MESSAGE_NAMES.has((node.property as ProgramNode).name as string)
  );
};

/** The children of a JSX element, as expression nodes. */
const jsxExpressionChildren = (node: ProgramNode): ProgramNode[] =>
  (node.children as ProgramNode[]).flatMap((child) =>
    child.type === "JSXExpressionContainer"
      ? [child.expression as ProgramNode]
      : [],
  );

/** Whether a JSX element is one of the error boxes. */
const isErrorBox = (node: ProgramNode): boolean => {
  if (node.type !== "JSXElement") return false;
  const name = (node.openingElement as ProgramNode).name as ProgramNode;
  return name.type === "JSXIdentifier" && ERROR_BOXES.has(name.name as string);
};

/** Whether an object property is `key: false`. */
const isFalseProperty = (node: ProgramNode): boolean => {
  if (node.type !== "Property") return false;
  const key = node.key as ProgramNode;
  const value = node.value as ProgramNode;
  return (
    key.type === "Identifier" &&
    key.name === "ok" &&
    value.type === "Literal" &&
    value.value === false
  );
};

/** The initializer of an object property named `error`, or undefined. */
const errorPropertyValue = (node: ProgramNode): ProgramNode | undefined => {
  if (node.type !== "ObjectExpression") return;
  const property = (node.properties as ProgramNode[]).find(
    (candidate) =>
      candidate.type === "Property" &&
      (candidate.key as ProgramNode).type === "Identifier" &&
      (candidate.key as ProgramNode).name === "error",
  );
  return property === undefined ? undefined : (property.value as ProgramNode);
};

/** One sentence finding at a node. */
const sentenceFinding = (
  node: ProgramNode,
  fix: string,
  problem: string,
): Found => ({
  fix,
  problem,
  rule: RESULT_SENTENCE,
  start: node.start as number,
});

/** Every finding of one parsed node, keyed by rule. */
const findingsOf = (node: ProgramNode): Found[] => {
  const name = calledName(node);
  if (name === "errorResult") {
    return literalText(argumentOf(node)) === null
      ? []
      : [
          sentenceFinding(
            node,
            "return `paramFault(...)`, a `refuse` code, or a `t(...)` message instead",
            "`errorResult` holds a sentence, so a page can print it",
          ),
        ];
  }
  if (name === "refuse" && readsAsSentence(argumentOf(node))) {
    return [
      sentenceFinding(
        node,
        "pass one code of the closed set, never a sentence",
        "`refuse` holds a sentence",
      ),
    ];
  }
  if (isErrorBox(node)) {
    return jsxExpressionChildren(node)
      .filter(isRawMessageValue)
      .map((child) => ({
        fix: "word the value with `t` or the page's own function",
        problem: "the box prints a raw error or message value",
        rule: RAW_RENDER,
        start: child.start as number,
      }));
  }
  if (
    node.type === "ObjectExpression" &&
    (node.properties as ProgramNode[]).some(isFalseProperty) &&
    readsAsSentence(errorPropertyValue(node))
  ) {
    return [
      {
        fix: "return `errorResult(`paramFault(...))`, a `refuse` code, or a `t(...)` message",
        problem: "a hand-written result holds a sentence",
        rule: RESULT_SENTENCE,
        start: node.start as number,
      },
    ];
  }
  return [];
};

/** Every sentence in a result and every raw error render in one file. */
export const findIssues = (file: string, content: string): PerFileFinding[] => {
  const { comments, program } = parseModule(file, content);
  const found = [...nodesOf(program)].flatMap(findingsOf);
  const siteLines = new Set(
    found.map((entry) => lineColumnAt(content, entry.start).line),
  );
  const { coveredLines, markerProblems } = evaluateIgnoreMarkers(
    MARKER,
    content,
    comments,
    siteLines,
  );
  return [
    ...found
      .map((entry) => ({
        ...entry,
        line: lineColumnAt(content, entry.start).line,
      }))
      .filter((entry) => !coveredLines.has(entry.line))
      .map(({ fix, line, problem, rule }) => ({ fix, line, problem, rule })),
    ...markerProblems,
  ].toSorted(byLine);
};

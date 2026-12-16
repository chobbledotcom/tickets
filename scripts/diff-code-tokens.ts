/**
 * Count the code tokens that a branch adds and removes, by area. Each changed
 * file is read on both sides and split into tokens, and the two token lists
 * are diffed. A formatter that wraps one call over four lines changes no
 * token, so the count follows the code and not the layout.
 *
 * A script file (`.ts`, `.tsx`, `.js`, `.jsx`) is parsed. Comments, imports,
 * re-exports and white space hold no token. Any other text file splits into
 * words and punctuation. A file that holds a NUL byte is binary and is left
 * out.
 */

import ts from "typescript";
import { flatMap, map, range, reduce } from "#fp";
import { follow, ownValue } from "#scripts/fp.ts";
import { type Area, addToAreaField, areaOf } from "./diff-code-lines-lib.ts";

/** The tokens one side of a branch adds and removes. */
export type TokenTally = { readonly added: number; readonly removed: number };

type AreaTallies = Readonly<Record<Area, TokenTally>>;

/** One changed file from `git diff --name-status`: its path on each side,
 *  absent for the side that does not hold it. */
export interface NameStatus {
  readonly newPath: string | undefined;
  readonly oldPath: string | undefined;
}

/** One changed file with its text on each side. */
export interface ChangedText extends NameStatus {
  readonly newText: string | undefined;
  readonly oldText: string | undefined;
}

/* jscpd:ignore-start -- static data, not code */
const SCRIPT_KINDS: Readonly<Record<string, ts.ScriptKind>> = {
  js: ts.ScriptKind.JS,
  jsx: ts.ScriptKind.JSX,
  ts: ts.ScriptKind.TS,
  tsx: ts.ScriptKind.TSX,
};
/* jscpd:ignore-end */

const scriptKindOf = (path: string): ts.ScriptKind | undefined => {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? undefined : ownValue(SCRIPT_KINDS, path.slice(dot + 1));
};

/** True for `import(...)` and `await import(...)`. */
const isDynamicImport = (expression: ts.Expression): boolean =>
  ts.isAwaitExpression(expression)
    ? isDynamicImport(expression.expression)
    : ts.isCallExpression(expression) &&
      expression.expression.kind === ts.SyntaxKind.ImportKeyword;

const importsAModule = (declaration: ts.VariableDeclaration): boolean =>
  declaration.initializer !== undefined &&
  isDynamicImport(declaration.initializer);

/** A `const { name } = await import("…")` statement. The cpd scans treat it
 *  as an import too. */
const isImportBinding = (node: ts.Node): boolean =>
  ts.isVariableStatement(node) &&
  node.declarationList.declarations.every(importsAModule);

const isReExport = (node: ts.Node): boolean =>
  ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined;

const isJsDoc = (node: ts.Node): boolean =>
  node.kind >= ts.SyntaxKind.FirstJSDocNode &&
  node.kind <= ts.SyntaxKind.LastJSDocNode;

const isBlankJsxText = (node: ts.Node): boolean =>
  ts.isJsxText(node) && node.containsOnlyTriviaWhiteSpaces;

const isEndOfFile = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.EndOfFileToken;

/** The rules for a node that holds no code token. */
const HOLDS_NO_TOKEN: ReadonlyArray<(node: ts.Node) => boolean> = [
  ts.isImportDeclaration,
  ts.isImportEqualsDeclaration,
  isReExport,
  isImportBinding,
  isJsDoc,
  isEndOfFile,
  isBlankJsxText,
];

const holdsNoToken = (node: ts.Node): boolean =>
  HOLDS_NO_TOKEN.some((rule) => rule(node));

/** One leaf's token. An empty list, such as a tag with no attributes, is a
 *  leaf with no text, and gives none. */
const leafToken = (file: ts.SourceFile, leaf: ts.Node): string[] => {
  const text = leaf.getText(file).trim();
  return text === "" ? [] : [text];
};

/** The code tokens below one node, in source order. */
const tokensBelow = (file: ts.SourceFile, node: ts.Node): string[] => {
  if (holdsNoToken(node)) return [];
  const children = node.getChildren(file);
  return children.length === 0
    ? leafToken(file, node)
    : flatMap((child: ts.Node) => tokensBelow(file, child))([...children]);
};

const fileTokens = (file: ts.SourceFile): string[] => tokensBelow(file, file);

const WORD_OR_MARK = /\w+|[^\s\w]/g;

/** The code tokens of one file, in order. */
export const codeTokens = (path: string, text: string): string[] => {
  const kind = scriptKindOf(path);
  return kind === undefined
    ? (text.match(WORD_OR_MARK) ?? [])
    : fileTokens(
        ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind),
      );
};

/** Where a run of equal tokens ends, starting from `before[x]` and
 *  `after[x - diagonal]`. Uses `follow`, not recursion: a run can hold
 *  thousands of tokens. */
const runEnd = (
  before: readonly string[],
  after: readonly string[],
  x: number,
  diagonal: number,
): number =>
  follow(x, (end) =>
    end < before.length &&
    end - diagonal < after.length &&
    before[end] === after[end - diagonal]
      ? end + 1
      : undefined,
  );

/** The furthest point reached on each diagonal after `distance` edits, as
 *  Myers' greedy diff finds them. Entry `i` is diagonal `2i - distance`. */
type Frontier = readonly number[];

/** The search state: the edits made so far, the frontier they reach, and
 *  whether it reaches the far corner. */
type Search = {
  readonly distance: number;
  readonly done: boolean;
  readonly frontier: Frontier;
};

/** The best start on entry `i` of the next frontier: one step right from the
 *  diagonal below, or one step down from the diagonal above. */
const nextStart = (previous: Frontier, i: number): number =>
  Math.max((previous[i - 1] ?? -1) + 1, previous[i] ?? -1);

/** Move the frontier forward by one edit. */
const advance: FrontierRule<Frontier> = (before, after, previous, distance) =>
  map((i: number) =>
    runEnd(before, after, nextStart(previous, i), 2 * i - distance),
  )(range(0, distance + 1));

/** A rule over the two token lists and the frontier after `distance` edits. */
type FrontierRule<Result> = (
  before: readonly string[],
  after: readonly string[],
  frontier: Frontier,
  distance: number,
) => Result;

/** True when some diagonal of the frontier reaches the far corner. */
const reachesEnd: FrontierRule<boolean> = (before, after, frontier, distance) =>
  frontier.some(
    (x, i) => x >= before.length && x - (2 * i - distance) >= after.length,
  );

/** The search after `distance` edits. */
const searchAt: FrontierRule<Search> = (before, after, frontier, distance) => ({
  distance,
  done: reachesEnd(before, after, frontier, distance),
  frontier,
});

/** One more edit. Once the search is done, the state stays. */
const searchStep =
  (before: readonly string[], after: readonly string[]) =>
  (search: Search): Search => {
    if (search.done) return search;
    const distance = search.distance + 1;
    return searchAt(
      before,
      after,
      advance(before, after, search.frontier, distance),
      distance,
    );
  };

/** The fewest single-token inserts and deletes that turn `before` into
 *  `after`. The search ends after at most one edit per token. */
const editDistance = (
  before: readonly string[],
  after: readonly string[],
): number =>
  reduce(
    searchStep(before, after),
    searchAt(before, after, [runEnd(before, after, 0, 0)], 0),
  )(range(0, before.length + after.length)).distance;

/** How many tokens at the start of two lists are equal. */
const sharedStart = (before: readonly string[], after: readonly string[]) =>
  runEnd(before, after, 0, 0);

/** The tokens one file adds and removes. The shared start and end are cut
 *  first, so a small edit to a long file stays cheap. */
export const editCounts = (
  before: readonly string[],
  after: readonly string[],
): TokenTally => {
  const start = sharedStart(before, after);
  const end = sharedStart(
    before.slice(start).toReversed(),
    after.slice(start).toReversed(),
  );
  const oldMiddle = before.slice(start, before.length - end);
  const newMiddle = after.slice(start, after.length - end);
  const kept =
    (oldMiddle.length + newMiddle.length - editDistance(oldMiddle, newMiddle)) /
    2;
  return { added: newMiddle.length - kept, removed: oldMiddle.length - kept };
};

/** How each `git diff --name-status` letter names its paths: an added file
 *  has only a new path, a deleted file only an old one, and a rename or copy
 *  names both. Any other letter names one path on both sides. */
const NAME_STATUS_PATHS: Readonly<
  Record<string, (first: string, second: string | undefined) => NameStatus>
> = {
  A: (first) => ({ newPath: first, oldPath: undefined }),
  C: (first, second) => ({ newPath: second, oldPath: first }),
  D: (first) => ({ newPath: undefined, oldPath: first }),
  R: (first, second) => ({ newPath: second, oldPath: first }),
};

const sameFile = (first: string): NameStatus => ({
  newPath: first,
  oldPath: first,
});

const nameStatusOf = (line: string): NameStatus => {
  const [status = "", first = "", second] = line.split("\t");
  return (NAME_STATUS_PATHS[status.charAt(0)] ?? sameFile)(first, second);
};

const hasText = (line: string): boolean => line.trim() !== "";

/** Read `git diff --name-status -M` into one entry per changed file. */
export const parseNameStatus = (text: string): NameStatus[] =>
  text.split("\n").filter(hasText).map(nameStatusOf);

const isText = (text: string | undefined): boolean =>
  text === undefined || !text.includes("\0");

const tokensOf = (path: string | undefined, text: string | undefined) =>
  path === undefined || text === undefined ? [] : codeTokens(path, text);

const NO_TOKENS: TokenTally = { added: 0, removed: 0 };

const EMPTY_TALLIES: AreaTallies = {
  other: NO_TOKENS,
  src: NO_TOKENS,
  test: NO_TOKENS,
};

/** The tallies with `count` more tokens on one side of one path's area. */
const addTo = (
  tallies: AreaTallies,
  path: string | undefined,
  side: keyof TokenTally,
  count: number,
): AreaTallies =>
  path === undefined
    ? tallies
    : addToAreaField(tallies, areaOf(path), side, count);

/** Fold one changed file into the tallies. The added tokens count against
 *  the new path's area and the removed tokens against the old path's area. */
const tallyFile = (tallies: AreaTallies, file: ChangedText): AreaTallies => {
  if (!isText(file.oldText) || !isText(file.newText)) return tallies;
  const counts = editCounts(
    tokensOf(file.oldPath, file.oldText),
    tokensOf(file.newPath, file.newText),
  );
  const withAdded = addTo(tallies, file.newPath, "added", counts.added);
  return addTo(withAdded, file.oldPath, "removed", counts.removed);
};

/** The tokens each area gains and loses across the changed files. */
export const tallyTokens = (files: ChangedText[]): AreaTallies =>
  reduce(tallyFile, EMPTY_TALLIES)(files);

const tallyLine = (name: string, tally: TokenTally): string =>
  `  ${name}: ${tally.added + tally.removed} (+${tally.added} -${tally.removed})`;

/** The token part of the report. */
export const formatTokenReport = (tallies: AreaTallies): string =>
  [
    "Code tokens changed (added + removed). Comments, imports and layout do not count:",
    tallyLine("src ", tallies.src),
    tallyLine("test", tallies.test),
  ].join("\n");

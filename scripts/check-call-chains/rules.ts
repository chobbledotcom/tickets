/**
 * Keep methods flat: find the chains of three or more named calls that repeat
 * at two or more sites in one tree (see "Keep methods flat" in AGENTS.md).
 *
 * A chain that repeats hides one helper. The sites all call `a(b(c(...)))`
 * where one helper says the same thing, so the check fails every chain that
 * repeats.
 */

import ts from "typescript";
import { iterateUntil, joinStrings, map, sumByKey } from "#fp";
import type { Counts } from "#scripts/check-runner.ts";
import { lineColumnAt } from "#scripts/line-column.ts";
import { blankSpans } from "#scripts/typescript-lex.ts";
import { childrenOf } from "#scripts/unread-fields/host.ts";

/** The fewest methods one chain must name to count. */
const CHAIN_LENGTH = 3;

/** The fewest sites a chain must repeat at to count. */
const REPEAT_LIMIT = 2;

/** One row's chain: where it sits, and the methods it nests, outermost first. */
export interface ChainSite {
  file: string;
  line: number;
  names: readonly string[];
}

/** One row of closing brackets, from its first to its last bracket. */
type Row = { end: number; start: number };

/** The row a chain must close: three closing brackets or more, in one run. */
const BRACKET_ROW = /[)\]}]{3,}/g;

const RULE = "repeated-chain";
const FIX = "write one helper for the chain, and call it from each site";

/** Every row of three or more adjacent closing brackets in one file. */
const rowsOf = (content: string): Row[] =>
  [...blankSpans(content, true).matchAll(BRACKET_ROW)].map((match) => ({
    end: match.index + match[0].length,
    start: match.index,
  }));

/** The method one call names, or null when it names none: a callback and a
 * curried application both name none. */
const calleeName = (call: ts.CallExpression): string | null => {
  const expression = call.expression;
  if (ts.isIdentifier(expression)) return expression.text;
  if (!ts.isPropertyAccessExpression(expression)) return null;
  return ts.isIdentifier(expression.expression)
    ? `${expression.expression.text}.${expression.name.text}`
    : expression.name.text;
};

/** Whether a node's last bracket sits inside one row. */
const closesInRow = (node: ts.Node, row: Row): boolean =>
  node.end > row.start && node.end <= row.end;

/** The named calls round one call, outermost first, so a curried application
 * keeps the methods it applies. */
const chainRound = (call: ts.CallExpression, row: Row): string[] =>
  iterateUntil<{ names: string[]; node: ts.Node | undefined }, string[]>(
    { names: [], node: call },
    ({ names, node }) => {
      if (node === undefined) return { done: true, value: names };
      const name =
        ts.isCallExpression(node) && closesInRow(node, row)
          ? calleeName(node)
          : null;
      return {
        done: false,
        next: {
          names: name === null ? names : [name, ...names],
          node: node.parent,
        },
      };
    },
  );

/** The chains one row closes, with a shorter chain that a longer chain in the
 * same row already holds left out, so one row counts once. */
const rowChains = (
  calls: readonly ts.CallExpression[],
  row: Row,
): string[][] => {
  const held = calls
    .filter((call) => closesInRow(call, row))
    .map((call) => chainRound(call, row))
    .filter((names) => names.length >= CHAIN_LENGTH);
  const unique = [
    ...new Map(held.map((names) => [names.join("("), names])).values(),
  ];
  return unique.filter(
    (names) =>
      !unique.some(
        (other) =>
          other.length > names.length &&
          names.every((name, index) => other[index] === name),
      ),
  );
};

/** Every call expression inside one TypeScript AST subtree. */
const callsIn = (node: ts.Node): ts.CallExpression[] => [
  ...(ts.isCallExpression(node) ? [node] : []),
  ...childrenOf(node).flatMap(callsIn),
];

/** Every chain of three or more named calls in one file, one site per chain
 * per row. */
export const chainSitesOf = (file: string, content: string): ChainSite[] => {
  const rows = rowsOf(content);
  if (rows.length === 0) return [];
  const source = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const calls = callsIn(source);
  return rows.flatMap((row) =>
    rowChains(calls, row).map((names) => ({
      file,
      line: lineColumnAt(content, row.start).line,
      names,
    })),
  );
};

/** The chain one run of names names, written `a(b(c(`. */
export const signatureOf = (names: readonly string[]): string =>
  joinStrings(map((name: string) => `${name}(`)(names));

/** Every chain of `CHAIN_LENGTH` adjacent methods inside one chain. */
export const runsOf = (names: readonly string[]): string[] =>
  names.flatMap((_, start) =>
    start + CHAIN_LENGTH > names.length
      ? []
      : [signatureOf(names.slice(start, start + CHAIN_LENGTH))],
  );

/** One chain name at each site that holds it, in reading order. */
const occurrencesOf = (
  sites: readonly ChainSite[],
): { signature: string; site: ChainSite }[] =>
  sites.flatMap((site) =>
    runsOf(site.names).map((signature) => ({ signature, site })),
  );

/** How many sites hold each chain that repeats at `REPEAT_LIMIT` sites or
 * more. A chain fewer sites hold is no duplication, so it counts nothing. */
export const countBySignature = (sites: readonly ChainSite[]): Counts =>
  Object.fromEntries(
    [
      ...sumByKey(
        ({ signature }: { signature: string }) => signature,
        () => 1,
      )(occurrencesOf(sites)),
    ].filter(([, count]) => count >= REPEAT_LIMIT),
  );

/** One finding, at the site a reader meets it. */
interface ChainFinding {
  fix: string;
  problem: string;
  rule: string;
  where: string;
}

/** Every site whose chain repeats at `REPEAT_LIMIT` sites or more, in reading
 * order. A chain that only one site holds is not a duplication. */
export const findIssues = (sites: readonly ChainSite[]): ChainFinding[] => {
  const counts = countBySignature(sites);
  return occurrencesOf(sites).flatMap(({ signature, site }) => {
    const repeatCount = counts[signature];
    return repeatCount === undefined
      ? []
      : [
          {
            fix: FIX,
            problem: `${signature} repeats at ${repeatCount} sites`,
            rule: RULE,
            where: `${site.file}:${site.line}`,
          },
        ];
  });
};

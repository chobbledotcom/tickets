/** The code-only text pass behind the dead-export scanner's matchers: the
 * text they read after comments, strings, template chunks, and regex
 * literals are blanked. Split from detectors.ts so the scanner and its
 * preprocessing each hold one concern. */

import { type LexicalSpan, lexicalSpans } from "#scripts/typescript-lex.ts";
import { templateHoles } from "#test-utils/template-holes.ts";

/**
 * One loader clause in source order. The pass copies a match through whole by
 * default, so the quoted names — which live inside string literals the pass
 * blanks — still reach the clause matcher. A `routeFromModule` entry names
 * one export. A `getPostRoute` entry names its GET and POST handlers, and its
 * path stays outside the match so it can never read as a symbol.
 */
const LOADER_CLAUSE_GLOBAL =
  /(?:lazyExport|routeFromModule)\(\s*\(\)\s*=>\s*import\([^)]+\),\s*"\w+"|getPostRoute\(\s*\(\)\s*=>\s*import\([^)]+\),\s*"\w+",\s*"\w+"/g;

const HAS_LOADER = /(?:lazyExport|routeFromModule|getPostRoute)\(/;

/** Replace every non-newline character with a space so line offsets stay fixed. */
const blankText = (text: string): string => text.replace(/[^\n]/g, " ");

/** The text of one template span: its literal chunks blanked, the code inside
 * each top-level interpolation kept through a recursive code-only pass. An
 * interpolation is executable code, so a name read there is a real use; a
 * nested template inside an interpolation follows the whole-literal rule. */
const templateCodeOnly = (content: string, span: LexicalSpan): string => {
  const parts: string[] = [];
  let cursor = span.start;
  for (const hole of templateHoles(content, span.start, span.end)) {
    const opening = hole.start - 2;
    parts.push(blankText(content.slice(cursor, opening)));
    parts.push(codeOnlyWalk(content.slice(opening, hole.end + 1), true));
    cursor = hole.end + 1;
  }
  parts.push(blankText(content.slice(cursor, span.end)));
  return parts.join("");
};

/** Render one lexical span: a template keeps its interpolation code, anything
 * else blanks whole. */
const renderSpan = (content: string, span: LexicalSpan): string =>
  span.kind === "string" && content[span.start] === "`"
    ? templateCodeOnly(content, span)
    : blankText(content.slice(span.start, span.end));

type TextRange = { end: number; start: number };

/** Every loader clause outside comments and string spans, in source order. */
const collectClauses = (content: string): TextRange[] => {
  if (!HAS_LOADER.test(content)) return [];
  return Array.from(content.matchAll(LOADER_CLAUSE_GLOBAL), (match) => ({
    end: match.index + match[0].length,
    start: match.index,
  }));
};

const renderClause = (
  content: string,
  clause: TextRange,
  keepClause: boolean,
): string => {
  const slice = content.slice(clause.start, clause.end);
  return keepClause ? slice : blankText(slice);
};

/** Advance past already-covered items and return the earliest remaining span
 * or loader clause. */
const nextWalkItem = (
  spans: readonly LexicalSpan[],
  clauses: readonly TextRange[],
  state: { clauseIndex: number; cursor: number; spanIndex: number },
): { end: number; span?: LexicalSpan; start: number } | null => {
  while (
    state.clauseIndex < clauses.length &&
    clauses[state.clauseIndex]!.start < state.cursor
  )
    state.clauseIndex++;
  while (
    state.spanIndex < spans.length &&
    spans[state.spanIndex]!.end <= state.cursor
  )
    state.spanIndex++;
  const span = spans[state.spanIndex];
  const clause = clauses[state.clauseIndex];
  if (clause && (!span || clause.start < span.start)) {
    state.clauseIndex++;
    return clause;
  }
  if (!span) return null;
  state.spanIndex++;
  return { end: span.end, span, start: span.start };
};

/**
 * The code-only text of `content`: comments, strings, template literal
 * chunks, and regex literals blanked to spaces, with newlines kept so line
 * offsets stay fixed. Clause-shaped text in a comment or a literal therefore
 * registers no import and no usage. The walk reuses the call-site scanner's
 * lexer spans and {@link templateHoles}, so it adds no second lexer. Two
 * stretches survive blanking: a loader clause (see {@link LOADER_CLAUSE_GLOBAL}),
 * and the executable code inside a template's interpolations.
 *
 * The loader clause's quoted names name the remote module and its export. The
 * import matchers read them, so {@link codeOnly} keeps the clause; a usage
 * matcher reads the whole clause as an import declaration and must not credit
 * those names, so {@link usageOnly} blanks it.
 */
const codeOnlyWalk = (content: string, keepClause: boolean): string => {
  const spans = [...lexicalSpans(content)];
  const clauses = collectClauses(content);
  const parts: string[] = [];
  const state = { clauseIndex: 0, cursor: 0, spanIndex: 0 };

  for (
    let item = nextWalkItem(spans, clauses, state);
    item !== null;
    item = nextWalkItem(spans, clauses, state)
  ) {
    parts.push(
      content.slice(state.cursor, item.start),
      item.span
        ? renderSpan(content, item.span)
        : renderClause(content, item, keepClause),
    );
    state.cursor = item.end;
  }
  parts.push(content.slice(state.cursor));
  return parts.join("");
};

/** The code-only text the import matchers read: a loader clause keeps its
 * quoted module path and export names. */
export const codeOnly = (content: string): string =>
  codeOnlyWalk(content, true);

/** The code-only text a usage matcher reads: a loader clause blanks, because
 * naming a remote module and export is no read of this file's own same-named
 * exports. */
export const usageOnly = (content: string): string =>
  codeOnlyWalk(content, false);

/**
 * The code-only text of every file in the corpus, computed once per corpus.
 * Keyed by the contents Map instance, so the corpus is only walked the first
 * time it is queried.
 */
const codeOnlyCache = new WeakMap<Map<string, string>, Map<string, string>>();

export const codeOnlyCorpus = (
  contents: Map<string, string>,
): Map<string, string> => {
  const cached = codeOnlyCache.get(contents);
  if (cached) return cached;
  const text = new Map(
    [...contents].map(([file, content]) => [file, codeOnly(content)]),
  );
  codeOnlyCache.set(contents, text);
  return text;
};

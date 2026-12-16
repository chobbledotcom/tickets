import { assert } from "@std/assert";
import { Lexer, type Token, type Tokens } from "marked";
import { iterateUntil } from "#fp";
import { mapWithState } from "#scripts/fp.ts";

export interface ProseBlock {
  columns: number[];
  lines: number[];
  text: string;
}

/* jscpd:ignore-start -- static marked token union declaration, not code */
type MarkdownToken =
  | Tokens.Blockquote
  | Tokens.Br
  | Tokens.Code
  | Tokens.Codespan
  | Tokens.Checkbox
  | Tokens.Def
  | Tokens.Del
  | Tokens.Em
  | Tokens.Escape
  | Tokens.Heading
  | Tokens.Hr
  | Tokens.HTML
  | Tokens.Image
  | Tokens.Link
  | Tokens.List
  | Tokens.ListItem
  | Tokens.Paragraph
  | Tokens.Space
  | Tokens.Strong
  | Tokens.Table
  | Tokens.Text;
/* jscpd:ignore-end */

/** How one kind of Markdown token is read: skipped, walked into, read as
 * prose, or blanked as a machine-owned span. */
type Policy =
  | "omit"
  | "container"
  | "list"
  | "prose"
  | "inline"
  | "text"
  | "span";

/* jscpd:ignore-start -- a list of strings, not code */
const POLICY: Record<MarkdownToken["type"], Policy> = {
  blockquote: "container",
  br: "span",
  checkbox: "span",
  code: "omit",
  codespan: "span",
  def: "omit",
  del: "inline",
  em: "inline",
  escape: "text",
  heading: "prose",
  hr: "omit",
  html: "span",
  image: "inline",
  link: "inline",
  list: "list",
  list_item: "container",
  paragraph: "prose",
  space: "omit",
  strong: "inline",
  table: "omit",
  text: "text",
};
/* jscpd:ignore-end */

/** Marked only emits the types `POLICY` names for the documents this check
 * reads. A type outside that record crashes loudly. */
const policyOf = (token: Token): Policy =>
  POLICY[token.type as MarkdownToken["type"]];

// Marked removes container prefixes, so a container's text is its lines
// without the markers: locate each line of `text` in `source`, in order.
const locateParts = (
  source: ProseBlock,
  text: string,
  start: number,
): readonly [number, ProseBlock] => {
  const spans = mapWithState(
    text.match(/[^\n]*\n|[^\n]+$/g) ?? [],
    start,
    (cursor, part) => {
      const index = source.text.indexOf(part, cursor);
      assert(
        index >= 0,
        `Cannot locate Markdown source: ${JSON.stringify(part)}`,
      );
      const end = index + part.length;
      return [end, { end, index }] as const;
    },
  );
  const nextCursor = spans.at(-1)?.end ?? start;
  return [
    nextCursor,
    {
      columns: spans.flatMap(({ index, end }) =>
        source.columns.slice(index, end),
      ),
      lines: spans.flatMap(({ index, end }) => source.lines.slice(index, end)),
      text,
    },
  ];
};

/** Every token the policies walk into carries its children and its own
 * text. */
const childrenOf = (token: MarkdownToken): Token[] => {
  assert("tokens" in token && token.tokens !== undefined, "No child tokens");
  return token.tokens;
};

const textOf = (token: MarkdownToken): string => {
  assert("text" in token, "No token text");
  return token.text;
};

const span = (text: string, line: number, column: number): ProseBlock => ({
  columns: Array.from({ length: text.length }, () => column),
  lines: Array.from({ length: text.length }, () => line),
  text,
});

const replacement = (source: ProseBlock, text: string): ProseBlock =>
  span(text, source.lines[0]!, source.columns[0]!);

const joinText = (parts: ProseBlock[]): ProseBlock => ({
  columns: parts.flatMap((part) => part.columns),
  lines: parts.flatMap((part) => part.lines),
  text: parts.map((part) => part.text).join(""),
});

/** Escape literal marker characters so prose cannot copy an exempt span's identity. */
const escapedText = (source: ProseBlock): ProseBlock =>
  joinText(
    source.text
      .split("")
      .map((ch, index) =>
        span(
          /[%\\]/.test(ch) ? `\\${ch}` : ch,
          source.lines[index]!,
          source.columns[index]!,
        ),
      ),
  );

type TokenReader<T> = ((token: MarkdownToken, raw: ProseBlock) => T) | null;

const readTokens = <T>(
  tokens: Token[],
  source: ProseBlock,
  readers: Record<Policy, TokenReader<T>>,
  empty: T,
): T[] =>
  mapWithState(tokens, 0, (cursor, rawToken) => {
    const token = rawToken as MarkdownToken;
    const reader = readers[policyOf(token)];
    if (reader === null) return [cursor, empty];
    const [nextCursor, located] = locateParts(source, token.raw, cursor);
    return [nextCursor, reader(token, located)];
  });

/** Read a token's children against its own located text. */
const readChildren = <T>(
  read: (tokens: Token[], source: ProseBlock) => T,
  token: MarkdownToken,
  raw: ProseBlock,
): T => read(childrenOf(token), locateParts(raw, textOf(token), 0)[1]);

/** The ways one inline Markdown token turns into prose parts. */
const INLINE_READERS: Record<Policy, TokenReader<ProseBlock>> = {
  container: null,
  inline: (token, raw) =>
    token.type === "link" && !token.raw.startsWith("[")
      ? replacement(raw, "%")
      : readChildren(inlineText, token, raw),
  list: null,
  omit: null,
  prose: null,
  span: (_token, raw) => replacement(raw, "%"),
  text: (token, raw) => {
    if (token.type === "escape" && textOf(token) === '"') {
      // An escaped double quote opens and closes no quoted span, so it
      // reads as the machine placeholder.
      return replacement(raw, "%");
    }
    return escapedText(
      token.type === "escape" ? locateParts(raw, textOf(token), 0)[1] : raw,
    );
  },
};

/** The prose of one run of inline Markdown. */
const inlineText = (tokens: Token[], source: ProseBlock): ProseBlock =>
  joinText(
    readTokens(tokens, source, INLINE_READERS, {
      columns: [],
      lines: [],
      text: "",
    }),
  );

/** One shared reader for paragraph prose and a list item's text: the same
 * inline children, read and normalised. */
const readAsProse = (token: MarkdownToken, raw: ProseBlock): ProseBlock[] => [
  normalizeInBlock(readChildren(inlineText, token, raw)),
];

/** The ways one block Markdown token turns into prose blocks. Null skips the
 * token without advancing the cursor (e.g. a checkbox or code block). */
const BLOCK_READERS: Record<Policy, TokenReader<ProseBlock[]>> = {
  container: (token, raw) => readChildren(blocksFrom, token, raw),
  inline: null,
  list: (token, raw) => {
    assert(token.type === "list", "Not a list token");
    return blocksFrom(token.items, raw);
  },
  omit: null,
  prose: readAsProse,
  span: null,
  text: readAsProse,
};

const blocksFrom = (tokens: Token[], source: ProseBlock): ProseBlock[] =>
  readTokens(tokens, source, BLOCK_READERS, []).flat();

/** Whether a still-open error constructor call holds the end of `before`:
 * the last `new XError(` in it with every parenthesis it opened still
 * unclosed. A call the prose already closed owns nothing after it. */
const insideErrorCall = (before: string): boolean => {
  const calls = [...before.matchAll(/\bnew\s+[A-Za-z]*Error\s*\(/gi)];
  if (calls.length === 0) return false;
  const call = calls[calls.length - 1]!;
  return iterateUntil(
    { depth: 0, index: call.index + call[0].length },
    ({ depth, index }) => {
      if (index >= before.length) return { done: true, value: true };
      const character = before[index];
      const nextDepth =
        depth + (character === "(" ? 1 : character === ")" ? -1 : 0);
      if (nextDepth < 0) return { done: true, value: false };
      return { done: false, next: { depth: nextDepth, index: index + 1 } };
    },
  );
};

/** The one linking token that may sit between the noun and the quotation:
 * the noun names the span, "e.g." introduces it, and no other word may. A
 * double quote between noun and token ends the construction. */
const NOUN_THROUGH_EG = /\b(?:error|message)\b[^"]*\be\.g\.\s*$/i;

/** The rule for a double-quoted span: it is machine-owned only when it
 * names an error message or code. The text before it decides — a still
 * open error constructor call holds it, the words "error" or "message"
 * sit before it, a colon does, or the noun links it through the one
 * linking token "e.g.". A quotation behind any other word is prose, and
 * the rules judge it. */
const errorOrCodeQuote = (before: string): boolean =>
  insideErrorCall(before) ||
  /\b(?:error|message)\s*$/i.test(before) ||
  /:\s*$/.test(before) ||
  NOUN_THROUGH_EG.test(before);

/** One prose part at its own source positions: a whitespace run becomes one
 * space at its opening position, `as` overrides the span at its opening
 * position, and any other text keeps each character's own position. */
const partOf = (
  source: ProseBlock,
  text: string,
  at: number,
  as?: string,
): ProseBlock => {
  if (as !== undefined || /\s/.test(text)) {
    return span(as ?? " ", source.lines[at]!, source.columns[at]!);
  }
  const end = at + text.length;
  return {
    columns: source.columns.slice(at, end),
    lines: source.lines.slice(at, end),
    text,
  };
};

/** Whether a token is a complete double-quoted span rather than a lone quote. */
const isQuotedSpan = (text: string): boolean =>
  text.startsWith('"') && text.length > 1;

/** The parts one quoted span adds. A machine-owned span becomes one
 * placeholder at the opening quote. A prose span keeps its words, each
 * whitespace run as one space, each part at its own source position. */
const quotedPartsOf = (
  source: ProseBlock,
  text: string,
  at: number,
): ProseBlock[] =>
  errorOrCodeQuote(source.text.slice(0, at))
    ? [partOf(source, text, at, "%")]
    : [...text.matchAll(/\s+|[^\s]+/g)].map((inner) =>
        partOf(source, inner[0], at + inner.index!),
      );

/** Collapse whitespace, so the block's identity is stable under rewrapping
 * and exempt-span length changes. */
const normalizeInBlock = (source: ProseBlock): ProseBlock => {
  const matches = [
    ...source.text.matchAll(
      /"(?:[^"\\]|\\[\s\S])*"|\s+|\b[eE]\.[gG]\.|(?:(?!\b[eE]\.[gG]\.)[^"\s])+|"/g,
    ),
  ];
  // When the noun links an exempt quote through "e.g.", blank the linking
  // token too, or the wordy rule judges the token that made the span exempt.
  const blankedEgStarts = new Set(
    matches.flatMap((match) => {
      if (!isQuotedSpan(match[0])) return [];
      const before = source.text.slice(0, match.index);
      return NOUN_THROUGH_EG.test(before) ? [before.trimEnd().length - 4] : [];
    }),
  );
  const parts = matches.flatMap((match) => {
    const text = match[0];
    const at = match.index;
    if (isQuotedSpan(text)) return quotedPartsOf(source, text, at);
    return [
      partOf(source, text, at, blankedEgStarts.has(at) ? "%" : undefined),
    ];
  });
  const joined = joinText(parts);
  const start = joined.text.length - joined.text.trimStart().length;
  const end = joined.text.trimEnd().length;
  return {
    columns: joined.columns.slice(start, end),
    lines: joined.lines.slice(start, end),
    text: joined.text.slice(start, end),
  };
};

const expandLine = (row: string, line: number): ProseBlock[] =>
  mapWithState(
    [...row.split("").entries()],
    0,
    (visualColumn, [index, character]) => {
      const expanded =
        character === "\t" ? " ".repeat(4 - (visualColumn % 4)) : character;
      return [
        visualColumn + expanded.length,
        span(expanded, line, index + 1),
      ] as const;
    },
  );

export const proseBlocks = (content: string): ProseBlock[] => {
  const rows = content.replace(/\r\n?/g, "\n").split("\n");
  const block = joinText(
    rows.flatMap((row, rowIndex) =>
      expandLine(rowIndex < rows.length - 1 ? `${row}\n` : row, rowIndex + 1),
    ),
  );
  return blocksFrom(Lexer.lex(block.text), block);
};

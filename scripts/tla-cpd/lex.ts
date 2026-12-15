import { iterateUntil } from "#fp";

export type SourceLocation = { line: number; column: number; position: number };
export type TlaToken = {
  kind: "identifier" | "number" | "string" | "operator";
  text: string;
  start: SourceLocation;
  end: SourceLocation;
};

export type TlaComment = { line: number; column: number; text: string };

/* jscpd:ignore-start -- a list of strings, not code */
const OPERATOR_SPELLINGS = [
  "-+->",
  "::=",
  "<=>",
  "...",
  "<<<",
  ">>>",
  "|->",
  "::",
  "==",
  "=>",
  "<=",
  ">=",
  "/=",
  "~>",
  "->",
  "<-",
  "<<",
  ">>",
  "[]",
  "<>",
  "/\\",
  "\\/",
  "..",
  "@@",
  "++",
  "--",
  "**",
  "//",
  "^^",
  "&&",
  "||",
  "|-",
  "|=",
  "-.",
  "!!",
  "??",
  "##",
  "$$",
  "%%",
  "~~",
  "\\X",
  ":=",
  "<:",
  ":>",
  "^+",
  "^*",
  "^#",
  "(+)",
  "(-)",
  "(.)",
  "(/)",
  "(\\X)",
  "\\",
];
/* jscpd:ignore-end */
/** Longest first, so a longer operator wins over its own prefix. */
const operators = OPERATOR_SPELLINGS.toSorted(
  (left, right) => right.length - left.length,
);
const identifier = /^[\p{N}_]*[\p{L}_][\p{L}\p{M}\p{N}_]*/u;
const number = /^(?:\d+\.\d+(?:[eE][+-]?\d+)?|\d+)/;
const radix = /^\\(?:[bB][01]+|[oO][0-7]+|[hH][0-9a-fA-F]+)/;
const namedOperator = /^\\[A-Za-z]+/;
const punctuation = /^[!#$%&'()*+,\-./:;<=>?@[\]^`{|}~¬∧∨≠≤≥∈∉⊆⊂∪∩∀∃⇒⇔×]/u;

type Cursor = SourceLocation & { source: string; sourceName: string };

const location = ({ column, line, position }: Cursor): SourceLocation => ({
  column,
  line,
  position,
});

const fail = (cursor: Cursor, message: string): never => {
  throw new Error(
    `${cursor.sourceName}:${cursor.line}:${cursor.column}: ${message}`,
  );
};

const advance = (cursor: Cursor, length: number): Cursor => {
  const segment = cursor.source.slice(
    cursor.position,
    cursor.position + length,
  );
  const parts = segment.split(/\r\n|\r|\n/);
  return {
    ...cursor,
    column:
      parts.length === 1 ? cursor.column + length : parts.at(-1)!.length + 1,
    line: cursor.line + parts.length - 1,
    position: cursor.position + length,
  };
};

const skipBlockComment = (cursor: Cursor): Cursor => {
  const end = iterateUntil(
    { depth: 1, position: cursor.position + 2 },
    ({ depth, position }) => {
      if (depth === 0) return { done: true, value: position };
      if (position === cursor.source.length) {
        fail(
          advance(cursor, position - cursor.position),
          "Unterminated block comment",
        );
      }
      if (cursor.source.startsWith("(*", position)) {
        return {
          done: false,
          next: { depth: depth + 1, position: position + 2 },
        };
      }
      if (cursor.source.startsWith("*)", position)) {
        return {
          done: false,
          next: { depth: depth - 1, position: position + 2 },
        };
      }
      return { done: false, next: { depth, position: position + 1 } };
    },
  );
  return advance(cursor, end - cursor.position);
};

const commentStep = (
  cursor: Cursor,
  next: Cursor,
): { comment: TlaComment; next: Cursor } => ({
  comment: {
    column: cursor.column,
    line: cursor.line,
    text: cursor.source.slice(cursor.position, next.position),
  },
  next,
});

const skipIgnored = (
  cursor: Cursor,
  rest: string,
): { comment?: TlaComment; next: Cursor } | null => {
  const whitespace = /^\s+/.exec(rest)?.[0];
  if (whitespace) return { next: advance(cursor, whitespace.length) };
  if (rest.startsWith("\\*")) {
    const end = rest.search(/[\r\n]/);
    const length = end < 0 ? rest.length : end;
    return commentStep(cursor, advance(cursor, length));
  }
  if (rest.startsWith("(*")) {
    return commentStep(cursor, skipBlockComment(cursor));
  }
  return null;
};

const readString = (cursor: Cursor, rest: string): string =>
  iterateUntil(1, (length) => {
    const character = rest[length];
    if (character === '"') {
      return { done: true, value: rest.slice(0, length + 1) };
    }
    if (character === undefined || character === "\r" || character === "\n") {
      fail(cursor, "Unterminated string literal");
    }
    if (character === "\\") {
      if (!/[tnfr"\\]/.test(rest[length + 1] ?? "")) {
        fail(cursor, "Invalid string escape");
      }
      return { done: false, next: length + 2 };
    }
    return { done: false, next: length + 1 };
  });

const finishToken = (
  cursor: Cursor,
  kind: TlaToken["kind"],
  text: string,
): { next: Cursor; token: TlaToken } => {
  const next = advance(cursor, text.length);
  return {
    next,
    token: { end: location(next), kind, start: location(cursor), text },
  };
};

const readToken = (
  cursor: Cursor,
  rest: string,
): { next: Cursor; token: TlaToken } => {
  if (rest.startsWith("*)")) {
    fail(cursor, "Unexpected block comment terminator");
  }
  if (rest.startsWith('"')) {
    return finishToken(cursor, "string", readString(cursor, rest));
  }
  const name = identifier.exec(rest)?.[0];
  if (name) return finishToken(cursor, "identifier", name);
  const numeric = radix.exec(rest)?.[0] ?? number.exec(rest)?.[0];
  if (numeric) return finishToken(cursor, "number", numeric);
  const text =
    /^(?:-{4,}|={4,})/.exec(rest)?.[0] ??
    namedOperator.exec(rest)?.[0] ??
    operators.find((candidate) => rest.startsWith(candidate)) ??
    punctuation.exec(rest)?.[0] ??
    fail(cursor, "Unrecognised TLA character");
  return finishToken(cursor, "operator", text);
};

export const lexTla = (
  source: string,
  sourceName: string,
): { comments: TlaComment[]; tokens: TlaToken[] } => {
  const tokens: TlaToken[] = [];
  const comments: TlaComment[] = [];
  iterateUntil<Cursor, void>(
    { column: 1, line: 1, position: 0, source, sourceName },
    (cursor) => {
      if (cursor.position >= source.length) {
        return { done: true, value: undefined };
      }
      const rest = source.slice(cursor.position);
      const ignored = skipIgnored(cursor, rest);
      if (ignored !== null) {
        if (ignored.comment !== undefined) {
          // single-assignment-ignore: appends lexed comment in linear time
          comments.push(ignored.comment);
        }
        return { done: false, next: ignored.next };
      }
      const { next, token } = readToken(cursor, rest);
      // single-assignment-ignore: appends lexed token in linear time
      tokens.push(token);
      return { done: false, next };
    },
  );
  return { comments, tokens };
};

export const tokenizeTla = (
  source: string,
  sourceName = "<input>",
): TlaToken[] => lexTla(source, sourceName).tokens;

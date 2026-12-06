/**
 * Call-site, redundant-constant-argument, and duplicate-type-shape detectors
 * for the "code quality" test suite.
 */

import {
  blankSpans,
  lexicalSpans,
  skipCommentOrString,
} from "#scripts/typescript-lex.ts";

/* -------------------------------------------------------------------------- *
 * Lightweight call-site scanner (used by the redundant-constant-argument      *
 * check). A small hand-written lexer rather than a full AST parser, matching  *
 * the regex-driven style of the rest of this file. It skips comments and      *
 * string/template literals so callee names and argument text are never        *
 * matched inside them. The tokenizer helpers and parseArgList are tested      *
 * directly so their index/argument contracts stay explicit.                  *
 * -------------------------------------------------------------------------- */

/** A single call expression discovered in a source file. */
export type CallSite = { name: string; args: string[]; line: number };

/** Keywords that are followed by `(` but are not function calls. */
const NON_CALL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "with",
  "return",
  "await",
  "typeof",
  "delete",
  "void",
  "new",
  "do",
  "yield",
  "super",
  "constructor",
]);

// These receive a single character the caller has already confirmed is in
// range (every call site is guarded by `< content.length`), so they take a
// definite `string` — no `undefined` guard, which would be a dead branch here.
const isIdentChar = (c: string): boolean => /[\w$]/.test(c);
const isIdentStart = (c: string): boolean => /[A-Za-z_$]/.test(c);
const isWhitespace = (c: string): boolean => /\s/.test(c);
const isOpenBracket = (c: string | undefined): boolean =>
  c === "(" || c === "[" || c === "{";
const isCloseBracket = (c: string | undefined): boolean =>
  c === ")" || c === "]" || c === "}";
const bracketDepthDelta = (c: string | undefined): number => {
  if (isOpenBracket(c)) return 1;
  if (isCloseBracket(c)) return -1;
  return 0;
};

/**
 * Parse a comma-separated argument list whose opening `(` is at `open`.
 * Returns the trimmed top-level arguments and the index of the closing `)`.
 * Nested brackets, strings and comments are skipped so only top-level commas
 * split arguments.
 */
export const parseArgList = (
  content: string,
  open: number,
): { args: string[]; end: number } => {
  const args: string[] = [];
  let depth = 1;
  let cur = open + 1;
  let p = open + 1;
  while (p < content.length && depth > 0) {
    const skipped = skipCommentOrString(content, p);
    if (skipped !== p) {
      p = skipped;
      continue;
    }
    const d = content[p];
    depth += bracketDepthDelta(d);
    if (depth === 0) {
      args.push(content.slice(cur, p).trim());
      break;
    }
    if (d === "," && depth === 1) {
      args.push(content.slice(cur, p).trim());
      cur = p + 1;
    }
    p++;
  }
  return { args: args.filter((a) => a.length > 0), end: p };
};

/** A call site keyed by character offset, before line numbers are resolved. */
type RawCall = { name: string; args: string[]; offset: number };

/**
 * Try to read an identifier-followed-by-`(` call starting at `i`.
 * Returns the parsed call (if any) and the index to continue scanning from.
 */
const readCallAt = (
  content: string,
  i: number,
  prevWord: string,
): { call: RawCall | null; word: string; next: number } => {
  let j = i;
  while (j < content.length && isIdentChar(content[j]!)) j++;
  const word = content.slice(i, j);
  let k = j;
  while (k < content.length && isWhitespace(content[k]!)) k++;
  const isCall =
    content[k] === "(" &&
    !NON_CALL_KEYWORDS.has(word) &&
    prevWord !== "function";
  const call = isCall
    ? { args: parseArgList(content, k).args, name: word, offset: i }
    : null;
  return { call, next: j, word };
};

/** Resolve byte offsets (in ascending order) to 1-based line numbers. */
const resolveLines = (content: string, calls: RawCall[]): CallSite[] => {
  let line = 1;
  let idx = 0;
  return calls.map((call) => {
    for (; idx < call.offset; idx++) if (content[idx] === "\n") line++;
    return { args: call.args, line, name: call.name };
  });
};

/** Extract every `name(...)` call site from a source file. */
export const extractCallSites = (content: string): CallSite[] => {
  const calls: RawCall[] = [];
  const spans = [...lexicalSpans(content)];
  let spanIndex = 0;
  let prevWord = "";
  let i = 0;
  while (i < content.length) {
    const c = content[i]!;
    const span = spans[spanIndex];
    if (span?.start === i) {
      // A comment is invisible to the code around it, so the word before it
      // still counts; a string is a value of its own and clears the guard.
      if (span.kind !== "comment") prevWord = "";
      i = span.end;
      spanIndex++;
      continue;
    }
    if (isIdentStart(c)) {
      const { call, word, next } = readCallAt(content, i, prevWord);
      if (call) calls.push(call);
      prevWord = word;
      i = next;
      continue;
    }
    if (!isWhitespace(c)) prevWord = "";
    i++;
  }
  return resolveLines(content, calls);
};

/* -------------------------------------------------------------------------- *
 * No redundant constant arguments                                            *
 * -------------------------------------------------------------------------- */

/** Minimum number of call sites before a constant argument is suspicious. */
export const MIN_CALL_SITES = 3;

/**
 * Built-in string/array/number methods whose constant literal arguments are
 * idiomatic, not redundant (e.g. `padStart(2, "0")`, `toFixed(2)`). These
 * share names with no application function, so ignoring them is safe.
 */
export const IGNORED_CALLEES = new Set([
  "at",
  "padStart",
  "padEnd",
  "toFixed",
  "toString",
  "repeat",
  "indexOf",
  "lastIndexOf",
  "charAt",
  "codePointAt",
  "localeCompare",
]);

/**
 * Intentional constant arguments that should not be flagged.
 * Format: "calleeName#position" with a justifying comment.
 */
export const ALLOWED_CONSTANT_ARGS = [
  // Built-in parseInt/Number.parseInt should always pass an explicit radix.
  "parseInt#1",
];

/** True for arguments that are constant literals (not variables/expressions). */
export const isConstantLiteral = (arg: string): boolean => {
  if (/^["'`]/.test(arg)) return true;
  if (/^-?\d/.test(arg)) return true;
  return (
    arg === "true" || arg === "false" || arg === "null" || arg === "undefined"
  );
};

/** A call site enriched with the file it was found in (for reporting). */
export type Site = { args: string[]; file: string; line: number };

/** Describe a single redundant-argument violation for a callee, or `null`. */
export const findRedundantArg = (
  name: string,
  sites: Site[],
): string | null => {
  if (IGNORED_CALLEES.has(name)) return null;
  if (sites.length < MIN_CALL_SITES) return null;
  // Only positions present in *every* call site count as "always passed".
  const sharedArity = Math.min(...sites.map((s) => s.args.length));
  for (let pos = 0; pos < sharedArity; pos++) {
    if (ALLOWED_CONSTANT_ARGS.includes(`${name}#${pos}`)) continue;
    // `pos < sharedArity` guarantees every site has an argument here.
    const values = sites.map((s) => s.args[pos] as string);
    if (!values.every(isConstantLiteral)) continue;
    const first = values[0] as string;
    if (!values.every((v) => v === first)) continue;
    const where = sites
      .map((s) => `${s.file}:${s.line}`)
      .slice(0, 4)
      .join(", ");
    const more = sites.length > 4 ? ", ..." : "";
    return `${name}() arg #${pos} is always ${first} across ${sites.length} calls (${where}${more}) — use a default parameter or constant`;
  }
  return null;
};

/* -------------------------------------------------------------------------- *
 * No duplicate type shapes                                                   *
 *                                                                            *
 * Two differently-named object types with the same members are a standing    *
 * invitation to one shared, reusable type. This scanner extracts every        *
 * object-shaped `type X = { … }` alias and `interface X { … }`, normalizes    *
 * the member list, and groups declarations by that shape so identical ones    *
 * under different names surface. It reuses the string/comment-aware           *
 * tokenizer above so braces, semicolons and commas inside strings or          *
 * comments never confuse the body-matching or member-splitting.               *
 * -------------------------------------------------------------------------- */

/** A single named object type discovered in a source file. `members` are the
 * normalized (whitespace-collapsed) top-level members, in source order. */
export type NamedTypeShape = {
  file: string;
  name: string;
  kind: "type" | "interface";
  members: string[];
};

/** Below this many members a shared shape isn't worth extracting: single-field
 * objects like `{ id: number }` collide coincidentally across unrelated route
 * params and rows, and forcing them to share a type hurts readability. */
export const MIN_TYPE_SHAPE_MEMBERS = 2;

/** Index of the `}` that closes the `{` at `open` in already-blanked `code`
 * (no strings/comments to skip), or -1 if unbalanced. */
const matchBrace = (code: string, open: number): number => {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
};

/** The `{`/`}` offsets of an interface body starting after its name at `pos`,
 * or null. Skips an optional `<…>` type-parameter/`extends` clause; a `=` or
 * `;` before the body means this wasn't an interface declaration. */
/** Change in angle-bracket nesting depth contributed by the char at `i`:
 * `+1` for `<`, `-1` for a `>` that is not part of an arrow `=>`, else `0`. */
const angleDepthDelta = (code: string, i: number): number => {
  const c = code[i];
  if (c === "<") return 1;
  if (c === ">" && code[i - 1] !== "=") return -1;
  return 0;
};

const parseInterfaceBody = (
  code: string,
  pos: number,
): { open: number; close: number } | null => {
  let depth = 0;
  for (let i = pos; i < code.length; i++) {
    depth += angleDepthDelta(code, i);
    if (depth !== 0) continue;
    const c = code[i];
    if (c === "{") {
      const close = matchBrace(code, i);
      return close === -1 ? null : { close, open: i };
    }
    if (c === ";" || c === "=") return null;
  }
  return null;
};

/**
 * From index `i` — where `code[i]` is `<` — skip a balanced `<…>` type-parameter
 * clause and return the index just after its closing `>`. If `code[i]` is not
 * `<`, returns `i` unchanged. An unbalanced clause consumes to end of input.
 */
const skipTypeParams = (code: string, i: number): number => {
  if (code[i] !== "<") return i;
  let depth = 0;
  let j = i;
  for (; j < code.length; j++) {
    depth += angleDepthDelta(code, j);
    if (depth === 0) {
      j++;
      break;
    }
  }
  return j;
};

/** Whether the character following a `type X = { … }` body may legitimately
 * terminate the alias (end of input, `;`, or a line break). */
const isTypeAliasBodyEnd = (after: string | undefined): boolean =>
  !after || after === ";" || after === "\n" || after === "\r";

/** Advance past whitespace in `code` from `i`. */
const skipSpace = (code: string, i: number): number => {
  let j = i;
  while (j < code.length && /\s/.test(code[j]!)) j++;
  return j;
};

/**
 * The `{`/`}` offsets of a `type X … = { … }` body starting after its name at
 * `pos`, or null when the alias isn't a whole-object type (a union, a mapped
 * type, `type X = Y`, etc.). Skips optional `<…>` type parameters, requires the
 * `=`, and requires the object to be the entire right-hand side.
 */
const parseTypeAliasBody = (
  code: string,
  pos: number,
): { open: number; close: number } | null => {
  let i = skipTypeParams(code, skipSpace(code, pos));
  i = skipSpace(code, i);
  if (code[i] !== "=") return null;
  i = skipSpace(code, i + 1);
  if (code[i] !== "{") return null;
  const close = matchBrace(code, i);
  if (close === -1) return null;
  let k = close + 1;
  while (k < code.length && (code[k] === " " || code[k] === "\t")) k++;
  if (!isTypeAliasBodyEnd(code[k])) return null;
  return { close, open: i };
};

/**
 * Split the interior of an object type into its normalized top-level members.
 * `code` (fully blanked) drives the bracket-depth and delimiter detection;
 * `text` (comments blanked, strings kept) supplies the member text. Angle
 * brackets nest so a comma inside `Map<a, b>` doesn't split, while `=>` is not
 * treated as a closing angle.
 */
export const splitTypeMembers = (
  code: string,
  text: string,
  innerStart: number,
  innerEnd: number,
): string[] => {
  const members: string[] = [];
  let depth = 0;
  let start = innerStart;
  const push = (end: number): void => {
    const raw = text.slice(start, end).replace(/\s+/g, " ").trim();
    if (raw) members.push(raw);
    start = end + 1;
  };
  for (let i = innerStart; i < innerEnd; i++) {
    const c = code[i];
    depth += bracketDepthDelta(c) + angleDepthDelta(code, i);
    if (depth === 0 && (c === ";" || c === ",")) push(i);
  }
  push(innerEnd);
  return members;
};

/** Every object-shaped `type`/`interface` declared in `content`, with its
 * normalized member list. Non-object aliases (unions, `type X = Y`, mapped
 * types) are skipped. */
export const extractTypeShapes = (
  content: string,
): { name: string; kind: "type" | "interface"; members: string[] }[] => {
  const code = blankSpans(content, true);
  const text = blankSpans(content, false);
  const shapes: {
    name: string;
    kind: "type" | "interface";
    members: string[];
  }[] = [];
  const declaration =
    /^[ \t]*(?:export[ \t]+)?(?:declare[ \t]+)?(type|interface)[ \t]+([A-Za-z_$][\w$]*)/gm;
  for (const m of code.matchAll(declaration)) {
    const kind = m[1] as "type" | "interface";
    const nameEnd = m.index + m[0].length;
    const body =
      kind === "interface"
        ? parseInterfaceBody(code, nameEnd)
        : parseTypeAliasBody(code, nameEnd);
    if (!body) continue;
    const members = splitTypeMembers(code, text, body.open + 1, body.close);
    shapes.push({ kind, members, name: m[2]!.trim() });
  }
  return shapes;
};

/** A stable signature for an object shape: its members, order-independent. */
export const typeShapeSignature = (members: string[]): string =>
  [...members].sort().join("; ");

/**
 * Group `defs` by shape and report each shape shared by two or more distinctly
 * named types. Shapes with fewer than {@link MIN_TYPE_SHAPE_MEMBERS} members
 * are ignored. No shape is exempt.
 */
export const findDuplicateTypeShapes = (defs: NamedTypeShape[]): string[] => {
  const groups = new Map<string, NamedTypeShape[]>();
  for (const def of defs) {
    if (def.members.length < MIN_TYPE_SHAPE_MEMBERS) continue;
    const signature = typeShapeSignature(def.members);
    const group = groups.get(signature) ?? [];
    group.push(def);
    groups.set(signature, group);
  }

  const violations: string[] = [];
  for (const [signature, group] of groups) {
    const distinct = new Map<string, NamedTypeShape>();
    for (const def of group) distinct.set(`${def.file}::${def.name}`, def);
    if (distinct.size < 2) continue;
    const where = [...distinct.values()]
      .map((d) => `${d.kind} ${d.name} (${d.file})`)
      .join(", ");
    violations.push(
      `duplicate type shape { ${signature} } — defined as ${where}; extract one shared type`,
    );
  }
  return violations.sort();
};

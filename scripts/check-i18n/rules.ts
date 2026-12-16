/**
 * Per-file detection of hard-coded user-facing strings: the rule behind
 * test/scripts/i18n-coverage.test.ts and the grader's i18n_catalog check.
 * The gate lives in that test, which also scans the whole tree in both
 * directions; this module holds the per-file rule both callers share.
 */

import { lineAt } from "#scripts/line-column.ts";
import { blankedViews, callArguments } from "#scripts/typescript-lex.ts";

/** t("key") / t('key') / t(`key`) not preceded by an identifier char. */
export const T_CALL = /(?<![A-Za-z0-9_$])t\(\s*(["'`])([^"'`]+)\1/g;

/** Hard-coded user-facing JSX attribute values. */
const ATTR =
  /\b(placeholder|title|aria-label|alt|label)\s*=\s*(["'])([^"'{][^"']*)\2/g;
/** Hard-coded user-facing object-property values in copy definition modules. */
const PROP =
  /\b(placeholder|title|label|hint|hintHtml|legend|summary|description|header|empty|emptyText)\s*:\s*(["'])([^"'{][^"']*)\2/g;
/** Table configs are object properties in both .ts and .tsx. Quoted values
 * sit on one line; template values are scanned whole-file below, because a
 * header often holds a row or attendee name and may span lines or carry a
 * quoted fallback inside its interpolation. */
const TABLE_PROP_QUOTED =
  /\b(header|empty|emptyText)\s*:\s*(["'])([^"'{][^"']*)\2/g;
const TABLE_PROP_TEMPLATE = /\b(header|empty|emptyText)\s*:\s*`([^`{][^`]*)`/g;
/** JSX text node: capitalised words containing a lowercase letter. The (?<!=)
 * skips `=> Foo<…>` arrow-return generics, which are types, not copy. */
const TEXT = /(?<!=)>\s*([A-Z][A-Za-z][A-Za-z ,.'!?&():-]{1,})\s*</g;

/** Copy-bearing modules outside src/ui/templates that must also be kept honest:
 * the shared form framework renders its own labels and submit buttons. */
export const EXTRA_SCAN_FILES = [
  "src/shared/forms/message-fields.tsx",
  "src/shared/forms/rendering.tsx",
  "src/shared/forms/submitted-value.ts",
  "src/shared/forms/validation.ts",
];

/** The template tree the backward scan walks. */
export const TEMPLATES_DIR = "src/ui/templates";

/** Comment lines never render to users, so strings in them aren't leftovers. */
const isCommentLine = (line: string): boolean => {
  const t = line.trimStart();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
};

/** Prose needing translation has a lowercase letter; bare numbers/symbols
 * (placeholder="0", "ID", "£") are locale-independent and don't count. */
/* jscpd:ignore-start -- one-line regex test coincidence */
const wordy = (s: string): boolean =>
  /[a-z]/.test(s.replaceAll(/\$\{[^}]*\}/g, ""));
/* jscpd:ignore-end */

/** One match as its reader-facing report line. */
type MatchLabel = (
  m: RegExpMatchArray,
  value: string,
  lineNo: number,
) => string;

/** Wordy matches of `re`, each reported through `label` with its line number.
 * `lineOf` derives the number from the match start, so one scan serves a
 * single line (a fixed number) and a whole file (counted from the newlines
 * before the match). `valueFrom` returns the user-facing value, or "" to drop
 * the match. */
const wordyMatches = (
  src: string,
  re: RegExp,
  valueFrom: (m: RegExpMatchArray) => string,
  lineOf: (start: number) => number,
  label: MatchLabel,
): string[] =>
  [...src.matchAll(re)].flatMap((m) => {
    const value = valueFrom(m);
    return wordy(value) ? [label(m, value, lineOf(m.index))] : [];
  });

const matchesOnLine = (
  line: string,
  lineNo: number,
  re: RegExp,
  valueGroup: number,
  label: MatchLabel,
): string[] =>
  wordyMatches(
    line,
    re,
    (m) => m[valueGroup]!,
    () => lineNo,
    label,
  );

/** Hard-coded strings in JSX attributes and text nodes on one line. */
const jsxLeftovers = (line: string, lineNo: number): string[] => [
  ...matchesOnLine(line, lineNo, ATTR, 3, (m, v, n) => `L${n} ${m[1]}="${v}"`),
  ...matchesOnLine(
    line,
    lineNo,
    TEXT,
    1,
    (_m, v, n) => `L${n} text "${v.trim()}"`,
  ),
];

/** One object-property hit as the reader-facing line. */
const propHit: MatchLabel = (m, value, lineNo) =>
  `L${lineNo} ${m[1]}: "${value}"`;

/** Hard-coded strings in object-property definitions on one line. TS copy
 * modules use the full property set; TSX adds table configs to its JSX scan.
 * Table templates are scanned whole-file below, so both file kinds see them
 * without a value being counted twice. */
const propLeftovers = (line: string, lineNo: number, isTs: boolean): string[] =>
  matchesOnLine(line, lineNo, isTs ? PROP : TABLE_PROP_QUOTED, 3, propHit);

/** Table template strings, scanned across lines: a template's value may hold
 * a newline, which the per-line pass cannot see. The line number stays the
 * opening line, and a match opening on a comment line is dropped — its
 * example is prose, not copy. */
const templatePropLeftovers = (src: string): string[] =>
  wordyMatches(
    src,
    TABLE_PROP_TEMPLATE,
    (m) => {
      const lineStart = src.lastIndexOf("\n", m.index) + 1;
      if (isCommentLine(src.slice(lineStart, m.index))) return "";
      // The template regex captures the value in every match.
      return m[2]!.replaceAll(/\s+/g, " ").trim();
    },
    (start) => lineAt(src, start),
    propHit,
  );

/** The response helpers whose second argument is a flash message. ok and
 * fail wrap redirect in src/shared/response.ts. */
const FLASH_CALL =
  /(?<![A-Za-z0-9_$.])(errorRedirect|infoRedirect|redirect|ok|fail)\s*\(/g;

/** A message argument that is exactly one string or template literal. */
const BARE_LITERAL =
  /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)$/;

/** The hard-coded flash messages one route source still passes to redirect,
 * errorRedirect, or infoRedirect. The message is the second argument, so the
 * scan reads that argument alone: a quoted path in the first argument and a
 * quoted option value later never count. The argument counts only when it is
 * exactly one string or template literal, so a t() call, a ternary of t()
 * calls, and a variable all pass. The scan reads blanked source, so a call
 * inside a comment never matches and a comment inside a call never hides its
 * message argument. */
export const flashLiterals = (source: string): string[] => {
  const { blank, code } = blankedViews(source);
  return [...blank.matchAll(FLASH_CALL)].flatMap((call) => {
    const { args, closed } = callArguments(
      code,
      blank,
      call.index + call[0].length - 1,
    );
    const message = closed ? args[1] : undefined;
    if (message === undefined) return [];
    const literal = message.text.match(BARE_LITERAL);
    if (literal === null) return [];
    // The match exists, so exactly one quote-style group holds the text.
    const value = (literal[1] ?? literal[2] ?? literal[3])!.trim();
    if (!wordy(value)) return [];
    return [`L${lineAt(code, message.start)} flash "${value}"`];
  });
};

/** Hard-coded user-facing strings still present in a file's source. */
export const leftoverLiterals = (src: string, isTs: boolean): string[] => [
  ...src.split("\n").flatMap((line, idx) => {
    if (isCommentLine(line)) return [];
    const lineNo = idx + 1;
    return [
      ...jsxLeftovers(line, lineNo),
      ...propLeftovers(line, lineNo, isTs),
    ];
  }),
  ...templatePropLeftovers(src),
];

/** Whether one source module ends in .ts rather than .tsx. */
export const isTsModule = (file: string): boolean => file.endsWith(".ts");

/** Whether the i18n rule applies to this file: a template module, or one of
 * the copy-bearing form modules outside the template tree. */
export const isI18nScanTarget = (file: string): boolean =>
  (file.startsWith(`${TEMPLATES_DIR}/`) &&
    (file.endsWith(".ts") || file.endsWith(".tsx"))) ||
  EXTRA_SCAN_FILES.includes(file);

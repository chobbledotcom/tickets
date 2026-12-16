import { type IterateStep, iterateUntil, mapNotNullish } from "#fp";
import { lineColumnAt } from "./line-column.ts";
import { blankSpans, skipCommentOrString } from "./typescript-lex.ts";

export type TestQualityFinding = {
  column: number;
  line: number;
  message: string;
  path: string;
};

// Count bare `expect(`/`assert*(` as well as project assertion helpers that
// wrap them, otherwise tests that only assert through helpers look empty.
const EXPECT_PATTERN = /\bexpect\w*\s*\(|\bassert\w*\s*\(/;
const WEAK_ASSERTION_PATTERNS: { message: string; pattern: RegExp }[] = [
  {
    message:
      "presence-only assertion; prefer checking the value, shape, or invariant",
    pattern: /expect\s*\([^;]+?\)\s*\.\s*toBe(?:Defined|Undefined)\s*\(/g,
  },
  {
    message:
      "truthiness assertion; prefer an exact value or contract-specific matcher",
    pattern: /expect\s*\([^;]+?\)\s*\.\s*toBe(?:Truthy|Falsy)\s*\(/g,
  },
  {
    message:
      "compound boolean assertion; split into contract-specific assertions",
    pattern:
      /expect\s*\([^)]*(?:&&|\|\||===|!==|>=|<=|>|<)[^)]*\)\s*\.\s*toBe\s*\(\s*(?:true|false)\s*\)/g,
  },
];

// Match test declarations, but not predicate calls such as regex.test(value).
const START_PATTERN = /\bDeno\.test\s*\(|(?<![.\w$])(?:test|it)\s*\(/g;

type BlockScan = { depth: number; index: number; seenOpen: boolean };

const parenDelta = (char: string): number =>
  char === "(" ? 1 : char === ")" ? -1 : 0;

const stepBlockEnd =
  (content: string) =>
  (state: BlockScan): IterateStep<BlockScan, number | null> => {
    const char = content[state.index];
    if (char === undefined) return { done: true, value: null };
    const skipped = skipCommentOrString(content, state.index);
    if (skipped !== state.index) {
      return { done: false, next: { ...state, index: skipped } };
    }
    const depth = state.depth + parenDelta(char);
    const seenOpen = state.seenOpen || char === "(";
    return seenOpen && depth === 0
      ? { done: true, value: state.index + 1 }
      : { done: false, next: { depth, index: state.index + 1, seenOpen } };
  };

const testBlockEnd = (content: string, start: number): number | null =>
  iterateUntil(
    { depth: 0, index: start, seenOpen: false },
    stepBlockEnd(content),
  );

const testBlockRanges = (content: string): { end: number; start: number }[] =>
  mapNotNullish(({ index }: RegExpExecArray) => {
    const end = testBlockEnd(content, index);
    return end === null ? null : { end, start: index };
  })(blankSpans(content, true).matchAll(START_PATTERN));

const findAssertionlessTests = (
  path: string,
  content: string,
): TestQualityFinding[] => {
  const code = blankSpans(content, true);
  return testBlockRanges(content)
    .filter(({ end, start }) => !EXPECT_PATTERN.test(code.slice(start, end)))
    .map(({ start }) => ({
      ...lineColumnAt(content, start),
      message: "test has no visible assertion",
      path,
    }));
};

/** Every `pattern` match in one file's comment-and-string-blanked code, with
 * the line and column each match sits on. */
const findWeakPattern = (
  path: string,
  content: string,
  { message, pattern }: { message: string; pattern: RegExp },
): TestQualityFinding[] =>
  Array.from(blankSpans(content, true).matchAll(pattern), (match) => ({
    ...lineColumnAt(content, match.index),
    message,
    path,
  }));

export const auditTestContent = (
  path: string,
  content: string,
): TestQualityFinding[] => [
  ...findAssertionlessTests(path, content),
  ...WEAK_ASSERTION_PATTERNS.flatMap((weak) =>
    findWeakPattern(path, content, weak),
  ),
];

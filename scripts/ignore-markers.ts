// effects: pure
/**
 * Shared parser for inline ignore markers (`// <tag>-ignore: <reason>`) used
 * by AST gates. A trailing marker covers its own line; a marker alone on its
 * line covers the line below. Reasons require at least three words, and unused
 * markers are reported as findings.
 */

import { lineColumnAt } from "#scripts/line-column.ts";
import { requireValue } from "#shared/required-value.ts";

/** One marker that is wrong. */
export interface MarkerProblem {
  fix: string;
  line: number;
  problem: string;
  rule: "marker-reason" | "unused-marker";
}

/** The comment parts read from oxc-parser output. */
export interface SourceComment {
  end: number;
  start: number;
  type: string;
  value: string;
}

/** One parsed marker comment and the line it covers. */
interface Marker {
  line: number;
  target: number;
  words: number;
}

/** Result of filtering site lines through a file's ignore markers. */
export interface MarkerCheckResult {
  coveredLines: ReadonlySet<number>;
  markerProblems: MarkerProblem[];
}

/** The fewest words a marker's reason holds. */
const MIN_REASON_WORDS = 3;

/** How many words a reason holds. */
const wordCount = (reason: string): number =>
  reason.split(/\s+/).filter((word) => word !== "").length;

/** Parse one comment into a marker when it matches `pattern`. */
const markerOf = (
  content: string,
  pattern: RegExp,
  comment: SourceComment,
): Marker | null => {
  if (comment.type !== "Line") return null;
  const match = pattern.exec(comment.value);
  if (match === null) return null;
  const { column, line } = lineColumnAt(content, comment.start);
  const before = content.slice(comment.start - (column - 1), comment.start);
  return {
    line,
    target: before.trim() === "" ? line + 1 : line,
    words: wordCount(
      requireValue(match[1], "A marker pattern holds one capture group."),
    ),
  };
};

/** Match `// <prefix>: <reason>` markers against the lines that hold sites. */
export const evaluateIgnoreMarkers = (
  prefix: string,
  content: string,
  comments: readonly SourceComment[],
  siteLines: ReadonlySet<number>,
): MarkerCheckResult => {
  const pattern = new RegExp(`^\\s*${prefix}:(.*)$`);
  const markers = comments.flatMap((comment) => {
    const marker = markerOf(content, pattern, comment);
    return marker === null ? [] : [marker];
  });
  const markerProblems: MarkerProblem[] = markers.flatMap((marker) => [
    ...(marker.words < MIN_REASON_WORDS
      ? [
          {
            fix: "write a reason of at least three words",
            line: marker.line,
            problem: `marker holds a reason of ${marker.words} word(s)`,
            rule: "marker-reason" as const,
          },
        ]
      : []),
    ...(siteLines.has(marker.target)
      ? []
      : [
          {
            fix: "delete the marker",
            line: marker.line,
            problem: "marker covers no site",
            rule: "unused-marker" as const,
          },
        ]),
  ]);
  return {
    coveredLines: new Set(markers.map(({ target }) => target)),
    markerProblems,
  };
};

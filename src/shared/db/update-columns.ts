// effects: pure
/**
 * Extract assigned column names from an UPDATE statement's SET clause.
 */

import { topLevelCommas } from "#shared/top-level-commas.ts";

const columnOfAssignment = (fragment: string): string | null => {
  const eqIdx = fragment.indexOf("=");
  if (eqIdx < 0) return null;
  const col = fragment
    .slice(0, eqIdx)
    .trim()
    .split(".")
    .at(-1)!
    .replace(/["`[\]]/g, "")
    .toLowerCase();
  return col || null;
};

/**
 * Return the lower-cased column names an UPDATE's SET clause assigns, or null
 * when none can be read. Commas inside parentheses or quotes are skipped.
 */
export const extractUpdateColumns = (
  statement: string,
): ReadonlySet<string> | null => {
  const setMatch = /\bSET\s+([\s\S]*?)(?:\s+WHERE\b|$)/i.exec(statement);
  if (!setMatch) return null;
  const setClause = setMatch[1]!.trim();
  const { commas } = topLevelCommas(setClause, {
    closers: ")",
    openers: "(",
    // A quoted SQL value is opaque: its brackets and commas split nothing.
    quotes: "'\"",
    start: 0,
    stopWhenClosed: false,
  });
  const starts = [0, ...commas.map((comma) => comma + 1)];
  const ends = [...commas, setClause.length];
  const columns = new Set(
    starts
      .map((start, index) =>
        columnOfAssignment(setClause.slice(start, ends[index]!).trim()),
      )
      .filter((col): col is string => col !== null),
  );
  return columns.size > 0 ? columns : null;
};

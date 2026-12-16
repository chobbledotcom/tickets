// effects: pure
/**
 * The commas of a line that sit at the base bracket level, and the index
 * that closed the nesting. The SQL column reader and the e2e label check
 * split at top-level commas this one way, so the two cannot drift apart.
 */

import { collectItems, stateCell } from "#shared/fp-cells.ts";

/** What one split found. */
export interface TopLevelCommas {
  /** Every comma that sits at the base level, in order. */
  readonly commas: readonly number[];
  /** The first index that closed past the base level, or the text's end
   * when nothing closed it or the scan did not stop. */
  end: number;
}

/** How one line is split at its top-level commas. */
export interface CommaSplit {
  /** Characters that close one nesting level, for example ")". */
  readonly closers: string;
  /** Characters that open one nesting level, for example "(". */
  readonly openers: string;
  /** Characters that open a quoted value whose contents neither nest nor
   * split. SQL doubling (a doubled quote) closes and reopens the value. */
  readonly quotes?: string;
  /** The first index the scan reads. */
  readonly start: number;
  /** Stop at the first character that closes past the base level. */
  readonly stopWhenClosed: boolean;
}

/** How one character changes the nesting level. */
const levelStep = (char: string, openers: string, closers: string): number =>
  (openers.includes(char) ? 1 : 0) - (closers.includes(char) ? 1 : 0);

/** Depth change for one parenthesis token: +1 for "(", -1 for ")", else 0. */
export const parenDelta = (token: string): number =>
  token === "(" ? 1 : token === ")" ? -1 : 0;

/** The quote state after one character. An opening quote enters a quoted
 * value, a matching one exits it. SQL doubling (a doubled quote) exits and
 * re-enters in one step. */
export const quoteStateAfter = (
  quoted: string | null,
  char: string,
  quotes: string | undefined,
): string | null => {
  if (quoted !== null) return char === quoted ? null : quoted;
  return quotes?.includes(char) ? char : null;
};

type CommaScan = {
  end: number;
  level: number;
  quoted: string | null;
};

const stepCommaScan = (
  state: CommaScan,
  i: number,
  char: string,
  split: CommaSplit,
  emit: (index: number) => void,
): { next: CommaScan; stop: boolean } => {
  // A quoted value is opaque: its brackets and commas split nothing.
  const quoted = quoteStateAfter(state.quoted, char, split.quotes);
  if (quoted !== null) return { next: { ...state, quoted }, stop: false };
  const level = state.level + levelStep(char, split.openers, split.closers);
  if (split.stopWhenClosed && level === -1) {
    return { next: { end: i, level, quoted }, stop: true };
  }
  if (char === "," && level === 0) emit(i);
  return { next: { ...state, level, quoted }, stop: false };
};

/**
 * The commas of `text` that sit at the base nesting level (see CommaSplit).
 * A fixed character list leaves no index arithmetic a mutant can
 * freeze (see TODO, "Loop-freezing mutants stall whole mutation runs").
 * `split("")` walks UTF-16 code units, so the indexes it reports work with
 * the string APIs every caller uses.
 */
export const topLevelCommas = (
  text: string,
  split: CommaSplit,
): TopLevelCommas => {
  const scan = stateCell<CommaScan>({
    end: text.length,
    level: 0,
    quoted: null,
  });
  const commas = collectItems<number>((emit) => {
    for (const [i, char] of text.split("").entries()) {
      if (i < split.start) continue;
      const { next, stop } = stepCommaScan(scan.get(), i, char, split, emit);
      scan.write(next);
      if (stop) break;
    }
  });
  return { commas, end: scan.get().end };
};

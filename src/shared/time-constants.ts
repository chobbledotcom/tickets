// effects: pure
/**
 * Pure epoch-time constants and date-string parsers that never read the wall
 * clock. Keeping these apart from `#shared/now.ts` lets pure modules use them
 * without taking a clock effect.
 */

/** Milliseconds in one day — for whole-day arithmetic on epoch times. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The epoch milliseconds a written date names, or null when it names none.
 * Wraps `Date.parse`, whose `NaN` failure mode leaks into arithmetic easily. */
export const parseDateMs = (value: string): number | null => {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
};

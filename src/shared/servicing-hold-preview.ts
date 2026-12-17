// effects: pure
import { isIsoDate } from "#shared/validation/date-string.ts";
export const HOLD_LISTING_TYPE_DAILY = "daily";

/** An incomplete browser date has an empty value, even when the box is not empty. */
export const serviceDateProblem = (
  start: string,
  hasDaily: boolean,
  badInput = false,
): "invalid-date" | "missing-date" | null => {
  if (badInput) return "invalid-date";
  if (start === "") return hasDaily ? "missing-date" : null;
  return isIsoDate(start) ? null : "invalid-date";
};

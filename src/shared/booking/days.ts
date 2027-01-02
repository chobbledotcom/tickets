// effects: pure
import { DAY_MS } from "#shared/time-constants.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";

/** UTC midnight keeps calendar days independent of clock changes. */
export const dayStartMs = (date: string): number =>
  Date.parse(`${date}T00:00:00Z`);

export const utcDay = (date: string, offset = 0): Date =>
  new Date(dayStartMs(date) + offset * DAY_MS);

/** The stored end is the first day after the stay. */
export const storedBookingDays = (
  date: string,
  endDate: string | null,
): { lastDay: Date | null; start: DateString } => {
  const start = parseDateStringOrThrow(date, "a stored booking date");
  const lastDay = endDate
    ? utcDay(parseDateStringOrThrow(endDate, "a stored booking end date"), -1)
    : null;
  return { lastDay, start };
};

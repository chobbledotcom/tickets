// effects: pure
import { dateRange } from "#shared/dates/index.ts";
import { epochMsToTzDate } from "#shared/timezone/index.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import {
  type DatePickerDate,
  selectableDates,
} from "#templates/date-picker.tsx";

/** Build the selectable Money days covered by stored activity. */
export const pickerDatesFromBounds = (
  bounds: { minMs: number; maxMs: number } | null,
  today: DateString,
  tz: string,
): DatePickerDate[] => {
  if (!bounds) return [];
  const startDay = parseDateStringOrThrow(
    epochMsToTzDate(bounds.minMs, tz),
    "a picker bound date",
  );
  const latest = parseDateStringOrThrow(
    epochMsToTzDate(bounds.maxMs, tz),
    "a picker bound date",
  );
  const endDay = latest > today ? latest : today;
  return selectableDates(dateRange(startDay, endDay));
};

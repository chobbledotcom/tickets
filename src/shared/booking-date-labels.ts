// effects: pure
import { storedBookingDays, utcDay } from "#shared/booking-days.ts";
import { DAY_NAMES } from "#shared/day-names.ts";

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const dayMonth = (date: Date): string =>
  `${date.getUTCDate()} ${MONTH_NAMES[date.getUTCMonth()]}`;

const dayMonthYear = (date: Date): string =>
  `${dayMonth(date)} ${date.getUTCFullYear()}`;

export const weekdayDateLabel = (date: Date): string =>
  `${DAY_NAMES[date.getUTCDay()]} ${dayMonthYear(date)}`;

/** The two ends share the year and month where possible. */
const compactRange = (start: Date, end: Date): string => {
  const last = dayMonthYear(end);
  if (start.getUTCFullYear() !== end.getUTCFullYear()) {
    return `${dayMonthYear(start)} – ${last}`;
  }
  if (start.getUTCMonth() !== end.getUTCMonth()) {
    return `${dayMonth(start)} – ${last}`;
  }
  return start.getUTCDate() === end.getUTCDate()
    ? last
    : `${start.getUTCDate()}–${last}`;
};

/** Both dates count towards the stay. */
export const formatDateRangeLabelCompactEn = (
  startDateStr: string,
  endDateStr: string,
): string => compactRange(utcDay(startDateStr), utcDay(endDateStr));

/** Only rows without a stored end use the fixed duration. */
export const bookedRangeLabel = (
  date: string | null,
  endDate: string | null,
  fallbackDurationDays = 1,
): string => {
  if (!date) return "";
  const { lastDay: storedLastDay, start } = storedBookingDays(date, endDate);
  const first = utcDay(start);
  const lastDay =
    storedLastDay ??
    (fallbackDurationDays > 1 ? utcDay(start, fallbackDurationDays - 1) : null);
  return lastDay && lastDay > first
    ? compactRange(first, lastDay)
    : weekdayDateLabel(first);
};

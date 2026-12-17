// effects: pure
/** The display half of the date helpers: the human-readable labels for days,
 *  months, and ranges, plus the calendar grid and month picker lists. */

import { settingsRead } from "#db/settings/read.ts";
import {
  formatDateRangeLabelCompactEn,
  MONTH_NAMES,
  weekdayDateLabel,
} from "#shared/booking-date-labels.ts";
import { utcDay } from "#shared/booking-days.ts";
import {
  addDays,
  dateRange,
  listingDateToCalendarDate,
  storedBookingSpan,
} from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";

export const formatDateLabel = (dateStr: string): string =>
  weekdayDateLabel(utcDay(dateStr));

/** The day of an ISO datetime, for display. */
export const datetimeDayLabel = (datetime: string): string =>
  formatDateLabel(datetime.slice(0, 10));

/**
 * Shift a YYYY-MM month string by `delta` months (negative goes backwards).
 * Crosses year boundaries: shiftMonth("2026-12", 1) → "2027-01".
 */
export const shiftMonth = (month: string, delta: number): string => {
  const d = new Date(`${month}-01T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + delta, 1))
    .toISOString()
    .slice(0, 7);
};

/**
 * Format a YYYY-MM month string for display, for example "July 2026".
 */
export const formatMonthLabel = (month: string): string => {
  const d = new Date(`${month}-01T00:00:00Z`);
  return `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/** Format a YYYY-MM-DD date as the short month and two-digit year a review
 *  card shows, for example "Nov '24". */
export const formatMonthYearShortLabel = (dateStr: string): string => {
  const d = new Date(`${dateStr.slice(0, 7)}-01T00:00:00Z`);
  const month = monthName(d.getUTCMonth());
  const year = String(d.getUTCFullYear());
  return `${month.slice(0, 3)} '${year.slice(-2)}`;
};

/**
 * List every YYYY-MM month within `yearsEitherSide` years of the given month's
 * year, in ascending order. For example, monthsAround("2026-03", 5) runs from
 * "2021-01" to "2031-12". Used to populate the calendar's month picker.
 */
export const monthsAround = (
  month: string,
  yearsEitherSide: number,
): string[] => {
  const year = new Date(`${month}-01T00:00:00Z`).getUTCFullYear();
  const start = `${year - yearsEitherSide}-01`;
  const count = (yearsEitherSide * 2 + 1) * 12;
  return Array.from({ length: count }, (_, i) => shiftMonth(start, i));
};

/**
 * Build the calendar grid for a YYYY-MM month as a flat list of YYYY-MM-DD
 * strings. The grid is whole Monday→Sunday weeks spanning the month plus one
 * extra full week on each side, so adjacent-month context is always visible.
 */
export const calendarGridDates = (month: string): DateString[] => {
  const first = parseDateStringOrThrow(`${month}-01`, "the calendar month");
  const firstDow = utcDay(first).getUTCDay();
  const start = addDays(first, -(((firstDow + 6) % 7) + 7));
  const last = addDays(
    parseDateStringOrThrow(
      `${shiftMonth(month, 1)}-01`,
      "the next calendar month",
    ),
    -1,
  );
  const lastDow = utcDay(last).getUTCDay();
  const end = addDays(last, ((7 - lastDow) % 7) + 7);
  return dateRange(start, end);
};

const monthName = (monthIndex: number): string =>
  requireValue(MONTH_NAMES[monthIndex], `Invalid month index: ${monthIndex}`);

/** Calendar days keep their date. Instants use the site's local day and time. */
export const formatRecordDate = (value: string, dayOnly = false): string => {
  const local =
    value.length === 10 ? value : utcToLocalInput(value, settingsRead.timezone);
  const month = monthName(Number(local.slice(5, 7)) - 1);
  const day = `${Number(local.slice(8, 10))} ${month.slice(0, 3)} ${local.slice(2, 4)}`;
  return dayOnly || local.length === 10 ? day : `${day}, ${local.slice(11)}`;
};

/** Daily order lines store calendar days with an exclusive end. */
export const formatRecordBookingRange = (
  startAt: string,
  endAt: string | null,
): string => {
  const { start, lastDay } = storedBookingSpan(
    startAt.slice(0, 10),
    endAt?.slice(0, 10) ?? null,
  );
  const first = formatRecordDate(start);
  return lastDay && lastDay > start
    ? `${first} – ${formatRecordDate(lastDay)}`
    : first;
};

/**
 * Format a booking's stored `[start_at, end_at)` ISO range as a human label.
 * 1-day bookings collapse to `formatDateLabel`. Multi-day bookings use the
 * compact English range formatter, which is inclusive: it subtracts 1 day
 * from end_at, the first midnight after the booked window.
 */
export const formatDateRangeLabel = (
  startIso: string | null,
  endIso: string | null,
): string => {
  if (!startIso) return "";
  const startDate = startIso.slice(0, 10);
  if (!endIso) return formatDateLabel(startDate);
  const startMs = new Date(startIso).getTime();
  const endMs = new Date(endIso).getTime();
  const diffDays = Math.round((endMs - startMs) / DAY_MS);
  if (diffDays <= 1) return formatDateLabel(startDate);
  const lastDay = new Date(endMs - DAY_MS).toISOString().slice(0, 10);
  return formatDateRangeLabelCompactEn(startDate, lastDay);
};

/**
 * Format a UTC ISO datetime as a date-only label in the configured timezone,
 * for example "Monday 15 June 2026" — no time. Returns "" for an
 * empty/invalid input. Used where a stored timestamp reads as a plain
 * published date (the public news post page).
 */
export const formatDateLongLabel = (utcIso: string): string => {
  const calendarDate = listingDateToCalendarDate(utcIso);
  return calendarDate ? formatDateLabel(calendarDate) : "";
};

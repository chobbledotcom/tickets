// effects: pure
/** Compact calendar dates and ordinal hover tooltips for UI display. */

import { settingsRead } from "#db/settings/read.ts";
import { MONTH_NAMES } from "#shared/booking-date-labels.ts";
import { utcDay } from "#shared/booking-days.ts";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { dailyBookingSpan } from "#shared/dates.ts";
import { DAY_NAMES } from "#shared/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import { utcToLocalInput } from "#shared/timezone.ts";

export type DayRange = {
  readonly firstDay: string;
  readonly lastDay: string | null;
};

type DateParts = {
  readonly day: number;
  readonly month: string;
  readonly monthIndex: number;
  readonly monthShort: string;
  readonly weekday: string;
  readonly year: number;
  readonly yearShort: string;
};

const ordinalSuffix = (day: number): string => {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  const mod10 = day % 10;
  if (mod10 === 1) return "st";
  if (mod10 === 2) return "nd";
  if (mod10 === 3) return "rd";
  return "th";
};

const dateParts = (dateStr: string): DateParts => {
  const date = utcDay(dateStr);
  const monthIndex = date.getUTCMonth();
  const month = requireValue(
    MONTH_NAMES[monthIndex],
    `Invalid month index: ${monthIndex}`,
  );
  const weekday = requireValue(
    DAY_NAMES[date.getUTCDay()],
    `Invalid weekday index: ${date.getUTCDay()}`,
  );
  const year = date.getUTCFullYear();
  return {
    day: date.getUTCDate(),
    month,
    monthIndex,
    monthShort: month.slice(0, 3),
    weekday,
    year,
    yearShort: String(year).slice(-2),
  };
};

const formatFull = (p: DateParts): string =>
  `${p.weekday} ${p.day}${ordinalSuffix(p.day)} of ${p.month} ${p.year}`;

const formatShort = (p: DateParts): string =>
  `${p.day} ${p.monthShort} ${p.yearShort}`;

/** Full weekday date with ordinal day for hover tooltips. */
export const formatOrdinalDate = (dateStr: string): string =>
  formatFull(dateParts(dateStr));

/** Short display date such as "1 Jan 27". */
export const formatShortDate = (dateStr: string): string =>
  formatShort(dateParts(dateStr));

/** Compact inclusive day range with full ordinal start and end tooltip text. */
export const formatShortDateRange = (
  firstDay: string,
  lastDay: string | null,
): { readonly label: string; readonly title: string } => {
  const start = dateParts(firstDay);
  if (!lastDay || lastDay <= firstDay) {
    return { label: formatShort(start), title: formatFull(start) };
  }
  const end = dateParts(lastDay);
  const title = `${formatFull(start)} to ${formatFull(end)}`;
  if (start.year !== end.year) {
    return { label: `${formatShort(start)} - ${formatShort(end)}`, title };
  }
  if (start.monthIndex !== end.monthIndex) {
    return {
      label: `${start.day} ${start.monthShort} - ${formatShort(end)}`,
      title,
    };
  }
  return {
    label: `${start.day}-${end.day} ${end.monthShort} ${end.yearShort}`,
    title,
  };
};

/** Inclusive local calendar day range for a booking period, or null if undated. */
export const bookingDayRangeOrNull = (
  period: BookingPeriod,
): DayRange | null => {
  if (period.startAt) {
    const { start, lastDay } = dailyBookingSpan(period.startAt, period.endAt);
    return { firstDay: start, lastDay };
  }
  if (!period.date) return null;
  const day =
    period.date.length === 10
      ? period.date
      : utcToLocalInput(period.date, settingsRead.timezone).slice(0, 10);
  return { firstDay: day, lastDay: null };
};

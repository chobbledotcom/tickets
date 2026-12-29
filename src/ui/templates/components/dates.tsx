// effects: pure
/** Reusable compact date and date-range elements with ordinal hover tooltips. */

import type { BookingPeriod } from "#shared/booking-timing.ts";
import {
  bookingDayRangeOrNull,
  formatOrdinalDate,
  formatShortDate,
  formatShortDateRange,
} from "#shared/short-dates.ts";

/** Render a single calendar date as "1 Jan 27" with a full ordinal tooltip. */
export const ShortDate = ({ date }: { readonly date: string }) => (
  <time datetime={date} title={formatOrdinalDate(date)}>
    {formatShortDate(date)}
  </time>
);

/** Render an inclusive day range compactly with full ordinal tooltip text. */
export const DateRange = ({
  firstDay,
  lastDay,
}: {
  readonly firstDay: string;
  readonly lastDay: string | null;
}) => {
  if (!lastDay || lastDay <= firstDay) return <ShortDate date={firstDay} />;
  const { label, title } = formatShortDateRange(firstDay, lastDay);
  return <span title={title}>{label}</span>;
};

/** Render a booking period using compact dates, or fallback text if undated. */
export const BookingDateRange = ({
  fallback,
  period,
}: {
  readonly fallback: string;
  readonly period: BookingPeriod;
}) => {
  const range = bookingDayRangeOrNull(period);
  return range ? (
    <DateRange firstDay={range.firstDay} lastDay={range.lastDay} />
  ) : (
    <span>{fallback}</span>
  );
};

// effects: pure
import * as v from "valibot";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { MAX_DURATION_DAYS } from "#types";

export const BOOKING_DAY_LIMITS = { max: MAX_DURATION_DAYS, min: 1 } as const;

const BookingDaysSchema = v.pipe(
  PositiveIntSchema,
  v.maxValue(BOOKING_DAY_LIMITS.max),
);

/** A blank means one day. Never shorten an invalid hold. */
export const parseBookingDays = (raw: string): number | null => {
  const trimmed = raw.trim();
  return trimmed === "" ? 1 : parseOrNull(BookingDaysSchema, trimmed);
};

/** The date of a fixed listing or the range that the customer booked. */
export type BookingPeriod = {
  readonly date: string;
  readonly startAt: string | null;
  readonly endAt: string | null;
};

type Timing = { readonly startDate: string; readonly dayCount: number };
export type SharedDates = Timing & { readonly hasMixedTimings: boolean };

/** A mixed range starts on the earliest day and shows the longest duration. */
export const resolveBookingTimings = (
  dates: readonly Timing[],
): SharedDates => {
  const [first] = dates;
  if (!first) return { dayCount: 1, hasMixedTimings: false, startDate: "" };
  return dates.reduce<SharedDates>(
    (range, { startDate, dayCount }) => ({
      dayCount: Math.max(range.dayCount, dayCount),
      hasMixedTimings:
        range.hasMixedTimings ||
        startDate !== first.startDate ||
        dayCount !== first.dayCount,
      startDate: startDate < range.startDate ? startDate : range.startDate,
    }),
    { ...first, hasMixedTimings: false },
  );
};

/** A change to either box applies the shared dates to all daily lines. */
export const keepIndividualDates = (
  saved: SharedDates,
  draft: { readonly dayCount: number | null; readonly startDate: string },
): boolean =>
  saved.hasMixedTimings &&
  saved.startDate === draft.startDate &&
  saved.dayCount === draft.dayCount;

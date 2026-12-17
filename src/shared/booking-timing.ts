// effects: pure
import { parseSignedInt } from "#shared/validation/number.ts";
import { MAX_DURATION_DAYS } from "#types";

export const BOOKING_DAY_LIMITS = { max: MAX_DURATION_DAYS, min: 1 } as const;

/** An optional blank lasts one day. Invalid input must not become a shorter hold. */
export const parseBookingDays = (raw: string): number | null => {
  const count = raw === "" ? 1 : parseSignedInt(raw);
  return count !== null &&
    count >= BOOKING_DAY_LIMITS.min &&
    count <= BOOKING_DAY_LIMITS.max
    ? count
    : null;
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
  draft: Timing,
): boolean =>
  saved.hasMixedTimings &&
  saved.startDate === draft.startDate &&
  saved.dayCount === draft.dayCount;

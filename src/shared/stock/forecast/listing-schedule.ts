// effects: pure
/** Pure listing schedule-shift checks for active stock allocation guards. */

import { zonedCalendarDay } from "#shared/dates.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import type { ListingType } from "#types";

type ListingScheduleFields = {
  readonly customisableDays: boolean;
  readonly date: string;
  readonly durationDays: number;
  readonly listingType: ListingType;
};

type PartialListingScheduleFields = {
  readonly [K in keyof ListingScheduleFields]?:
    | ListingScheduleFields[K]
    | undefined;
};

/** Effective calendar day of a stored listing date in `timezone`, if dated. */
export const listingCalendarDay = (
  date: string,
  timezone: string,
): DateString | undefined =>
  date === "" ? undefined : zonedCalendarDay(date, timezone);

/** Next fixed daily duration when a listing edit rewrites existing dated
 *  booking ranges, or null when existing booking spans stay as stored. */
export const nextFixedDailyDuration = (
  stored: Pick<
    ListingScheduleFields,
    "customisableDays" | "durationDays" | "listingType"
  >,
  input: PartialListingScheduleFields,
): number | null => {
  const nextType = input.listingType ?? stored.listingType;
  const nextCustomisable = input.customisableDays ?? stored.customisableDays;
  const nextDuration = input.durationDays ?? stored.durationDays;
  if (
    stored.listingType !== "daily" ||
    nextType !== "daily" ||
    nextCustomisable
  ) {
    return null;
  }
  return stored.customisableDays || nextDuration !== stored.durationDays
    ? nextDuration
    : null;
};

/** Whether a listing edit changes the effective calendar days of its existing
 *  bookings (standard date day, undated switch move, or fixed daily span). */
export const listingEditShiftsBookingDates = (
  stored: ListingScheduleFields,
  input: PartialListingScheduleFields,
  movingUndated: boolean,
  timezone: string,
): boolean => {
  if (movingUndated) return true;
  if (
    stored.listingType === "standard" &&
    listingCalendarDay(input.date ?? stored.date, timezone) !==
      listingCalendarDay(stored.date, timezone)
  ) {
    return true;
  }
  return nextFixedDailyDuration(stored, input) !== null;
};

// effects: pure
/** Pure listing schedule-shift checks for active stock allocation guards. */

import {
  type ListingRangeState,
  nextFixedDailyDuration,
} from "#booking/span-rules.ts";
import { zonedCalendarDay } from "#shared/dates.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type ListingScheduleFields = ListingRangeState & {
  readonly date: string;
};

/** Effective calendar day of a stored listing date in `timezone`, if dated. */
export const listingCalendarDay = (
  date: string,
  timezone: string,
): DateString | undefined =>
  date === "" ? undefined : zonedCalendarDay(date, timezone);

/** Whether a listing edit changes the effective calendar days of its existing
 *  bookings (standard date day, undated switch move, or fixed daily span). */
export const listingEditShiftsBookingDates = (
  stored: ListingScheduleFields,
  input: Pick<ListingInput, keyof ListingScheduleFields>,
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

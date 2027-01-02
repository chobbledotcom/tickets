import { expect } from "@std/expect";
import { settings } from "#db/settings.ts";
import { addDays } from "#shared/dates/index.ts";
import { todayInTz } from "#shared/timezone/index.ts";
import { testDate } from "#test-utils/dates.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

type AttendeeRow = Awaited<ReturnType<typeof getAttendeesRaw>>[number];

/** Assert a listing has exactly `count` attendee rows and return them. */
export const expectAttendeeLineCount = async (
  listingId: number,
  count: number,
): Promise<AttendeeRow[]> => {
  const rows = await getAttendeesRaw(listingId);
  expect(rows.length).toBe(count);
  return rows;
};

/**
 * Assert a 302 and the one-standard-line (undated) + one-daily-line (on `date`)
 * shape shared by the mixed single/multi-day integration tests; returns the
 * daily rows for any further per-test checks.
 */
export const expectMixedStandardAndDailyLines = async (
  response: Response,
  standardId: number,
  dailyId: number,
  date: string,
): Promise<AttendeeRow[]> => {
  expect(response.status).toBe(302);
  const stdAttendees = await expectAttendeeLineCount(standardId, 1);
  expect(stdAttendees[0]!.date).toBeNull();
  const dailyAttendees = await expectAttendeeLineCount(dailyId, 1);
  expect(dailyAttendees[0]!.date).toBe(date);
  return dailyAttendees;
};

const everyDay = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** A one-day daily listing bookable every day of the week. */
export const everydayDailyListing = (
  overrides: Parameters<typeof createTestListing>[0] = {},
) =>
  createTestListing({
    bookableDays: everyDay,
    durationDays: 1,
    listingType: "daily",
    maxAttendees: 50,
    ...overrides,
  });

/** Tomorrow's date in the configured timezone (the standard bookable day). */
export const tomorrowInTz = (): string =>
  addDays(testDate(todayInTz(settings.timezone)), 1);

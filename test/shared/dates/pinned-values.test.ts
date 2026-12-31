/**
 * Pins exact outputs of the date helpers so small slips can't hide: every
 * day and month name in a rendered label, hour rounding, calendar-grid
 * boundaries, and booked-range arithmetic. Each
 * assertion here exists to fail under a specific one-token change that the
 * broader behaviour tests in dates.test.ts did not distinguish.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bookedRangeLabel } from "#booking/date-labels.ts";
import { VALID_DAY_NAMES } from "#shared/dates/day-names.ts";
import {
  addMonthsIso,
  bookedSpanDays,
  dateRange,
  getBookableStartDates,
  startOfHour,
  widestDatedEntry,
} from "#shared/dates/index.ts";
import { calendarGridDates, formatDateLabel } from "#shared/dates/labels.ts";
import { testDate } from "#test-utils/dates.ts";
import { testListing } from "#test-utils/factories.ts";
import { useSetting } from "#test-utils/settings.ts";

describe("dates — pinned values", () => {
  useSetting({ timezone: "UTC" });

  it("a full week of labels names every day exactly", () => {
    // 2026-03-01 is a Sunday, so this week walks DAY_NAMES in order.
    const labels = [1, 2, 3, 4, 5, 6, 7].map((day) =>
      formatDateLabel(`2026-03-0${day}`),
    );
    expect(labels).toEqual([
      "Sunday 1 March 2026",
      "Monday 2 March 2026",
      "Tuesday 3 March 2026",
      "Wednesday 4 March 2026",
      "Thursday 5 March 2026",
      "Friday 6 March 2026",
      "Saturday 7 March 2026",
    ]);
  });

  it("labels name every month of the year", () => {
    const monthNames = [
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
    ];
    for (const [index, month] of monthNames.entries()) {
      const iso = `2026-${String(index + 1).padStart(2, "0")}-15`;
      assertStringIncludes(formatDateLabel(iso), ` 15 ${month} 2026`);
    }
  });

  it("adding months clamps a month-end start to each target month's length", () => {
    // From 31 January, every non-leap target month clamps to its true length.
    const expectedDays = [28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for (const [index, day] of expectedDays.entries()) {
      expect(addMonthsIso("2026-01-31T12:00:00.000Z", index + 1)).toBe(
        `2026-${String(index + 2).padStart(2, "0")}-${day}T12:00:00.000Z`,
      );
    }
  });

  it("startOfHour zeroes minutes, seconds and milliseconds but keeps the hour", () => {
    const rounded = startOfHour(new Date("2026-07-10T13:47:23.456Z"));
    expect(rounded.toISOString()).toBe("2026-07-10T13:00:00.000Z");
  });

  it("a date range includes both of its ends", () => {
    expect(dateRange(testDate("2026-01-30"), testDate("2026-02-01"))).toEqual([
      "2026-01-30",
      "2026-01-31",
      "2026-02-01",
    ]);
    expect(dateRange(testDate("2026-02-01"), testDate("2026-02-01"))).toEqual([
      "2026-02-01",
    ]);
  });

  it("a range whose start is past its end is empty", () => {
    expect(dateRange(testDate("2026-02-01"), testDate("2026-01-30"))).toEqual(
      [],
    );
  });

  it("the calendar grid for a Sunday-ending month stops one week after it", () => {
    // May 2026 ends on a Sunday — the exact case where a one-day slip in the
    // month's last day would stretch the padding a whole extra week.
    const grid = calendarGridDates("2026-05");
    expect(grid[0]).toBe("2026-04-20");
    expect(grid.at(-1)).toBe("2026-06-07");
    expect(grid.length).toBe(49);
  });

  it("customisable-days listings offer late starts their fixed duration would exclude", () => {
    const base = {
      bookableDays: [...VALID_DAY_NAMES],
      durationDays: 3,
      listingType: "daily" as const,
      maximumDaysAfter: 4,
      minimumDaysBefore: 0,
    };
    const flexible = getBookableStartDates(
      testListing({ ...base, customisableDays: true }),
      [],
    );
    const fixed = getBookableStartDates(
      testListing({ ...base, customisableDays: false }),
      [],
    );
    expect(flexible.length).toBeGreaterThan(fixed.length);
    expect(flexible.at(-1)! > fixed.at(-1)!).toBe(true);
  });

  it("a booking with no stored range spans exactly one day", () => {
    expect(bookedSpanDays(null, null)).toBe(1);
  });

  it("the booked-range label ends the day before the exclusive end date", () => {
    expect(bookedRangeLabel("2026-07-01", "2026-07-03")).toBe("1–2 July 2026");
  });

  it("the widest dated entry is the latest end date, not the latest entry", () => {
    const entry = (date: string, end: string | null) => ({
      attendee: { date, end_date: end },
    });
    const first = entry("2026-01-01", "2026-01-05");
    const widest = entry("2026-01-02", "2026-01-10");
    const later = entry("2026-01-03", "2026-01-07");
    expect(widestDatedEntry([first, widest, later])).toBe(widest);
  });
});

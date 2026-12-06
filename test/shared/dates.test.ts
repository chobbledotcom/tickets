import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  addDays,
  addMonthsIso,
  getAvailableDates,
  getNextBookableDate,
  isBookingRangeValid,
} from "#shared/dates.ts";
import { DAY_NAMES, VALID_DAY_NAMES } from "#shared/day-names.ts";
import { today } from "#test-utils/booking-model-fixtures.ts";
import { testDate } from "#test-utils/dates.ts";
import { testHoliday } from "#test-utils/db-helpers/holidays.ts";
import { testListing } from "#test-utils/factories.ts";
import { useSetting } from "#test-utils/settings.ts";

describe("dates", () => {
  useSetting({ timezone: "UTC" });
  describe("addDays", () => {
    test("adds positive days to a date", () => {
      expect(addDays(testDate("2026-01-01"), 5)).toBe("2026-01-06");
    });

    test("adds zero days returns same date", () => {
      expect(addDays(testDate("2026-06-15"), 0)).toBe("2026-06-15");
    });

    test("handles month boundary", () => {
      expect(addDays(testDate("2026-01-30"), 3)).toBe("2026-02-02");
    });

    test("handles year boundary", () => {
      expect(addDays(testDate("2026-12-30"), 5)).toBe("2027-01-04");
    });

    test("handles large number of days", () => {
      expect(addDays(testDate("2026-01-01"), 365)).toBe("2027-01-01");
    });
  });

  describe("addMonthsIso", () => {
    test("clamps Jan 31 + 1mo to Feb 28", () => {
      expect(addMonthsIso("2026-01-31T12:00:00.000Z", 1)).toBe(
        "2026-02-28T12:00:00.000Z",
      );
    });

    test("clamps Jan 31 + 1mo to Feb 29 in leap year", () => {
      expect(addMonthsIso("2024-01-31T12:00:00.000Z", 1)).toBe(
        "2024-02-29T12:00:00.000Z",
      );
    });

    test("clamps to Feb 28 in a non-leap century year (1900)", () => {
      // 1900 is divisible by 100 but not 400, so it is NOT a leap year.
      expect(addMonthsIso("1900-01-31T12:00:00.000Z", 1)).toBe(
        "1900-02-28T12:00:00.000Z",
      );
    });

    test("clamps to Feb 29 in a leap century year (2000)", () => {
      // 2000 is divisible by 400, so it IS a leap year.
      expect(addMonthsIso("2000-01-31T12:00:00.000Z", 1)).toBe(
        "2000-02-29T12:00:00.000Z",
      );
    });

    test("clamps Mar 31 + 1mo to Apr 30", () => {
      expect(addMonthsIso("2026-03-31T00:00:00.000Z", 1)).toBe(
        "2026-04-30T00:00:00.000Z",
      );
    });

    test("year rollover Dec 15 + 1mo", () => {
      expect(addMonthsIso("2026-12-15T00:00:00.000Z", 1)).toBe(
        "2027-01-15T00:00:00.000Z",
      );
    });

    test("12-month renewal", () => {
      expect(addMonthsIso("2026-05-17T00:00:00.000Z", 12)).toBe(
        "2027-05-17T00:00:00.000Z",
      );
    });

    test("zero months returns canonical ISO string", () => {
      expect(addMonthsIso("2026-05-17T09:30:00.000Z", 0)).toBe(
        "2026-05-17T09:30:00.000Z",
      );
    });

    test("preserves time component", () => {
      expect(addMonthsIso("2026-01-15T14:30:45.123Z", 2)).toBe(
        "2026-03-15T14:30:45.123Z",
      );
    });
  });

  describe("getAvailableDates", () => {
    /** A daily listing with a 5-day duration, full week, wide date range —
     *  the fixture two duration-override tests share. */
    const dailyOverrideListing = () =>
      testListing({
        bookableDays: [...VALID_DAY_NAMES],
        durationDays: 5,
        listingType: "daily",
        maximumDaysAfter: 14,
        minimumDaysBefore: 0,
      });

    /** The daily-override listing plus a single one-day holiday at day+2 —
     *  the shared arrange behind the duration-override tests below. */
    const overrideListingWithDay2Holiday = () => {
      const holidayDay = addDays(testDate(today()), 2);
      return {
        holidays: [
          testHoliday({
            endDate: holidayDay,
            name: "H",
            startDate: holidayDay,
          }),
        ],
        listing: dailyOverrideListing(),
      };
    };

    test("returns dates filtered by bookable days", () => {
      const listing = testListing({
        bookableDays: ["Monday"],
        listingType: "daily",
        maximumDaysAfter: 14,
        minimumDaysBefore: 0,
      });

      const dates = getAvailableDates(listing, []);
      expect(dates.length).toBeGreaterThan(0);
      // Every returned date should be a Monday
      for (const d of dates) {
        const dayName = DAY_NAMES[new Date(`${d}T00:00:00Z`).getUTCDay()];
        expect(dayName).toBe("Monday");
      }
    });

    const dailyListingWithAllDays = () =>
      testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 7,
        minimumDaysBefore: 0,
      });

    const makeHoliday = (name: string, start: string, end: string) => [
      { endDate: end, id: 1, name, startDate: start },
    ];

    test("excludes holidays", () => {
      const holidayDate = addDays(testDate(today()), 1);
      const dates = getAvailableDates(
        dailyListingWithAllDays(),
        makeHoliday("Holiday", holidayDate, holidayDate),
      );
      assert(!dates.includes(holidayDate));
    });

    test("excludes holiday ranges", () => {
      const holidayStart = addDays(testDate(today()), 1);
      const holidayEnd = addDays(testDate(today()), 3);
      const dates = getAvailableDates(
        dailyListingWithAllDays(),
        makeHoliday("Holiday Range", holidayStart, holidayEnd),
      );
      assert(!dates.includes(holidayStart));
      assert(!dates.includes(addDays(testDate(today()), 2)));
      assert(!dates.includes(holidayEnd));
    });

    test("respects minimum_days_before", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 10,
        minimumDaysBefore: 3,
      });

      const dates = getAvailableDates(listing, []);
      const earliest = dates[0]!;
      expect(earliest >= addDays(testDate(today()), 3)).toBe(true);
    });

    test("uses 730 days when maximum_days_after is 0 (unlimited)", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 0,
        minimumDaysBefore: 0,
      });

      const dates = getAvailableDates(listing, []);
      const latest = dates[dates.length - 1]!;
      // Should extend close to 730 days (2 years)
      expect(latest >= addDays(testDate(today()), 700)).toBe(true);
    });

    test("respects maximum_days_after when non-zero", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 7,
        minimumDaysBefore: 0,
      });

      const dates = getAvailableDates(listing, []);
      const latest = dates[dates.length - 1]!;
      expect(latest <= addDays(testDate(today()), 7)).toBe(true);
    });

    test("returns empty array when no bookable days match", () => {
      // Pick a day name that is not in the 7-day range from today.
      const listing = testListing({
        bookableDays: [],
        listingType: "daily",
        maximumDaysAfter: 7,
        minimumDaysBefore: 0,
      });

      const dates = getAvailableDates(listing, []);
      expect(dates).toEqual([]);
    });

    test("excludes multi-day start dates whose range covers a holiday", () => {
      const holidayStart = addDays(testDate(today()), 3);
      const holidays = [
        {
          endDate: holidayStart,
          id: 1,
          name: "Conflict",
          startDate: holidayStart,
        },
      ];
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        durationDays: 3,
        listingType: "daily",
        maximumDaysAfter: 14,
        minimumDaysBefore: 0,
      });
      const dates = getAvailableDates(listing, holidays);
      // day+1 start → covers day 1,2,3 → contains holidayStart → excluded
      assert(!dates.includes(addDays(testDate(today()), 1)));
      // day+3 start is the holiday itself → excluded
      assert(!dates.includes(holidayStart));
      // day+4 start → covers day 4,5,6 → no holiday → included
      assertArrayIncludes(dates, [addDays(testDate(today()), 4)]);
    });

    test("durationOverride filters by the given span instead of duration_days", () => {
      // duration_days (5) is the max, but a customisable listing's date list
      // is built per day, so every bookable start appears.
      const { listing, holidays } = overrideListingWithDay2Holiday();
      // With duration 5 the day+1 start spans the holiday and is excluded;
      // with an override of 1 it is offered.
      assert(
        !getAvailableDates(listing, holidays).includes(
          addDays(testDate(today()), 1),
        ),
      );
      assertArrayIncludes(getAvailableDates(listing, holidays, 1), [
        addDays(testDate(today()), 1),
      ]);
    });

    test("durationOverride of 0 is clamped to one day, not treated as absent", () => {
      // An explicit 0 is a provided override (clamped to the 1-day minimum),
      // distinct from omitting it, which falls back to duration_days.
      // `0 ?? duration_days` keeps the 0.
      const { listing, holidays } = overrideListingWithDay2Holiday();
      // Override 0 → a 1-day span: the day+1 start clears the day+2 holiday.
      // Were 0 mistaken for "absent" it would use duration_days (5), which
      // spans the holiday, and the day would be excluded.
      assertArrayIncludes(getAvailableDates(listing, holidays, 0), [
        addDays(testDate(today()), 1),
      ]);
    });
  });

  describe("isBookingRangeValid", () => {
    const dailyAllDays = () =>
      testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 10,
        minimumDaysBefore: 0,
      });

    test("accepts a holiday-free range within the booking window", () => {
      expect(isBookingRangeValid(dailyAllDays(), today(), 3, [])).toBe(true);
    });

    test("rejects a range that overlaps a holiday", () => {
      const holidayDay = addDays(testDate(today()), 2);
      const holidays = [
        { endDate: holidayDay, id: 1, name: "H", startDate: holidayDay },
      ];
      expect(isBookingRangeValid(dailyAllDays(), today(), 3, holidays)).toBe(
        false,
      );
    });

    test("rejects a range that runs past the booking window", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 2,
        minimumDaysBefore: 0,
      });
      expect(isBookingRangeValid(listing, today(), 5, [])).toBe(false);
    });

    test("rejects a start date before the earliest bookable date", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 10,
        minimumDaysBefore: 2,
      });
      expect(isBookingRangeValid(listing, today(), 1, [])).toBe(false);
    });

    test("rejects a range that hits a non-bookable weekday", () => {
      // Only Mondays are bookable, so a 2-day span from a Monday includes
      // Tuesday and must be rejected.
      const listing = testListing({
        bookableDays: ["Monday"],
        listingType: "daily",
        maximumDaysAfter: 21,
        minimumDaysBefore: 0,
      });
      const monday = getAvailableDates(listing, [])[0]!;
      expect(isBookingRangeValid(listing, monday, 2, [])).toBe(false);
    });
  });

  describe("getNextBookableDate", () => {
    test("returns the first available date", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 14,
        minimumDaysBefore: 0,
      });

      const result = getNextBookableDate(listing, []);
      expect(result).toBe(today());
    });

    test("returns null when no bookable days configured", () => {
      const listing = testListing({
        bookableDays: [],
        listingType: "daily",
        maximumDaysAfter: 7,
        minimumDaysBefore: 0,
      });

      expect(getNextBookableDate(listing, [])).toBeNull();
    });

    test("skips start dates whose multi-day range extends past the window", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        durationDays: 3,
        listingType: "daily",
        maximumDaysAfter: 4,
        minimumDaysBefore: 0,
      });
      const result = getNextBookableDate(listing, []);
      expect(result).toBe(today());
      const dates = getAvailableDates(listing, []);
      // A 3-day booking can only start on days 0, 1, or 2 — day 3 and 4
      // can't fit a 3-day range within the 4-day window.
      expect(dates.length).toBeLessThanOrEqual(3);
      assert(!dates.includes(addDays(testDate(today()), 4)));
    });

    test("skips holidays", () => {
      const todayStr = today();
      const holidays = [
        { endDate: todayStr, id: 1, name: "Holiday", startDate: todayStr },
      ];

      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 7,
        minimumDaysBefore: 0,
      });

      const result = getNextBookableDate(listing, holidays);
      expect(result).toBe(addDays(testDate(todayStr), 1));
    });

    test("respects minimum_days_before", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 10,
        minimumDaysBefore: 3,
      });

      const result = getNextBookableDate(listing, []);
      expect(result).toBe(addDays(testDate(today()), 3));
    });

    test("returns null when all dates fall on holidays", () => {
      const start = addDays(testDate(today()), 1);
      const end = addDays(testDate(today()), 3);
      const holidays = [
        { endDate: end, id: 1, name: "Long Holiday", startDate: start },
      ];

      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 3,
        minimumDaysBefore: 1,
      });

      expect(getNextBookableDate(listing, holidays)).toBeNull();
    });

    test("uses 730 days when maximum_days_after is 0", () => {
      const listing = testListing({
        bookableDays: [...VALID_DAY_NAMES],
        listingType: "daily",
        maximumDaysAfter: 0,
        minimumDaysBefore: 0,
      });

      const result = getNextBookableDate(listing, []);
      expect(result).toBe(today());
    });

    test("returns first matching day when only specific days are bookable", () => {
      const listing = testListing({
        bookableDays: ["Monday"],
        listingType: "daily",
        maximumDaysAfter: 14,
        minimumDaysBefore: 0,
      });

      const result = getNextBookableDate(listing, []);
      expect(result).not.toBeNull();
      const dayName = DAY_NAMES[new Date(`${result}T00:00:00Z`).getUTCDay()];
      expect(dayName).toBe("Monday");
    });
  });
});

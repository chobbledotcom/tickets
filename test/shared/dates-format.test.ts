import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bookedRangeLabel } from "#booking/date-labels.ts";
import {
  addDays,
  bookedSpanDays,
  daysAgo,
  formatDatetimeLabel,
  formatDatetimeShort,
  formatTimeAgo,
  listingDateToCalendarDate,
  normalizeDatetime,
  parseIsoDateParam,
  widestDatedEntry,
} from "#shared/dates/index.ts";
import { todayInTz } from "#shared/timezone/index.ts";
import { today } from "#test-utils/booking-model-fixtures.ts";
import { testDate } from "#test-utils/dates.ts";
import { testWithSetting, useSetting } from "#test-utils/settings.ts";

describe("dates formatting and ranges", () => {
  useSetting({ timezone: "UTC" });

  describe("parseIsoDateParam", () => {
    it("accepts a well-formed real date", () => {
      expect(parseIsoDateParam("2026-08-20")).toBe("2026-08-20");
    });

    it("rejects an absent value", () => {
      expect(parseIsoDateParam(null)).toBe(null);
    });

    it("rejects a malformed value", () => {
      expect(parseIsoDateParam("20/08/2026")).toBe(null);
      expect(parseIsoDateParam("2026-8-20")).toBe(null);
    });

    it("rejects a rolled-over calendar impossibility", () => {
      expect(parseIsoDateParam("2026-02-30")).toBe(null);
    });

    it("rejects an unparseable month", () => {
      expect(parseIsoDateParam("2026-99-01")).toBe(null);
    });
  });

  describe("bookedRangeLabel", () => {
    it("is empty without a booked date", () => {
      expect(bookedRangeLabel(null, null)).toBe("");
    });

    it("a single booked day reads as one date", () => {
      expect(bookedRangeLabel("2027-02-02", null)).toBe(
        "Tuesday 2 February 2027",
      );
    });

    it("the stored [start, end) range renders its actual span", () => {
      expect(bookedRangeLabel("2027-02-02", "2027-02-05")).toBe(
        "2\u20134 February 2027",
      );
    });

    it("a degenerate stored range (one day) reads as one date", () => {
      expect(bookedRangeLabel("2027-02-02", "2027-02-03")).toBe(
        "Tuesday 2 February 2027",
      );
    });

    it("a legacy row without a stored end falls back to the fixed duration", () => {
      expect(bookedRangeLabel("2027-02-02", null, 3)).toBe(
        "2\u20134 February 2027",
      );
    });

    it("the chosen duration includes leap day and stops before March", () => {
      expect(bookedRangeLabel("2028-02-28", null, 2)).toBe(
        "28–29 February 2028",
      );
    });

    it("a stay across New Year shows both years and the last booked day", () => {
      expect(bookedRangeLabel("2027-12-31", "2028-01-02")).toBe(
        "31 December 2027 – 1 January 2028",
      );
    });

    it("the stored range outranks the fixed-duration fallback", () => {
      expect(bookedRangeLabel("2027-02-02", "2027-02-04", 7)).toBe(
        "2\u20133 February 2027",
      );
    });
  });

  describe("widestDatedEntry", () => {
    const entry = (date: string | null, endDate: string | null) => ({
      attendee: { date, end_date: endDate },
    });

    it("is null when every entry is date-less", () => {
      expect(widestDatedEntry([entry(null, null)])).toBeNull();
    });

    it("picks the entry whose booked range ends last", () => {
      const narrow = entry("2027-02-02", "2027-02-03");
      const wide = entry("2027-02-02", "2027-02-06");
      const narrowB = entry("2027-02-02", "2027-02-03");
      expect(widestDatedEntry([narrow, wide, narrowB])).toBe(wide);
    });

    it("an end-less dated entry sorts below any ranged stay", () => {
      const dayOnly = entry("2027-02-02", null);
      const ranged = entry("2027-02-02", "2027-02-04");
      expect(widestDatedEntry([dayOnly, ranged])).toBe(ranged);
      expect(widestDatedEntry([dayOnly])).toBe(dayOnly);
    });
  });

  describe("bookedSpanDays", () => {
    it("counts the whole days of a [start, end) range", () => {
      expect(
        bookedSpanDays("2026-08-01T00:00:00Z", "2026-08-03T00:00:00.000Z"),
      ).toBe(2);
    });

    it("a one-day range and a degenerate range both read as 1", () => {
      expect(
        bookedSpanDays("2026-08-01T00:00:00Z", "2026-08-02T00:00:00.000Z"),
      ).toBe(1);
      expect(
        bookedSpanDays("2026-08-01T00:00:00Z", "2026-08-01T00:00:00.000Z"),
      ).toBe(1);
    });

    it("a missing start or end reads as 1", () => {
      expect(bookedSpanDays(null, "2026-08-02T00:00:00Z")).toBe(1);
      expect(bookedSpanDays("2026-08-01T00:00:00Z", null)).toBe(1);
    });
  });

  describe("normalizeDatetime", () => {
    it("normalizes datetime-local (16 chars) to full ISO string", () => {
      const result = normalizeDatetime("2026-06-15T14:30", "date");
      expect(result).toBe("2026-06-15T14:30:00.000Z");
    });

    it("handles datetime with seconds", () => {
      const result = normalizeDatetime("2026-06-15T14:30:00", "date");
      expect(result).toBe("2026-06-15T14:30:00.000Z");
    });

    it("throws on invalid datetime string", () => {
      expect(() => normalizeDatetime("not-a-date", "date")).toThrow(
        "Invalid date",
      );
    });

    it("includes the label in the error message", () => {
      expect(() => normalizeDatetime("bad-value", "closes_at")).toThrow(
        "Invalid closes_at",
      );
    });

    testWithSetting(
      "converts datetime-local to UTC using timezone",
      { timezone: "Europe/London" },
      () => {
        const result = normalizeDatetime("2026-06-15T14:30", "date");
        expect(result).toBe("2026-06-15T13:30:00.000Z");
      },
    );
  });

  describe("listingDateToCalendarDate", () => {
    it("converts UTC datetime to YYYY-MM-DD in UTC", () => {
      expect(listingDateToCalendarDate("2026-06-15T14:00:00.000Z")).toBe(
        "2026-06-15",
      );
    });

    testWithSetting(
      "converts UTC datetime to local date in timezone",
      { timezone: "Europe/London" },
      () => {
        expect(listingDateToCalendarDate("2026-06-15T23:30:00.000Z")).toBe(
          "2026-06-16",
        );
      },
    );

    it("returns null for empty string", () => {
      expect(listingDateToCalendarDate("")).toBeNull();
    });

    it("returns null for invalid datetime", () => {
      expect(listingDateToCalendarDate("not-a-date")).toBeNull();
    });

    testWithSetting(
      "returns null for invalid timezone",
      { timezone: "Invalid/Zone" },
      () => {
        expect(
          listingDateToCalendarDate("2026-06-15T14:00:00.000Z"),
        ).toBeNull();
      },
    );

    it("handles midnight UTC", () => {
      expect(listingDateToCalendarDate("2026-03-01T00:00:00.000Z")).toBe(
        "2026-03-01",
      );
    });

    it("pads single-digit month and day", () => {
      expect(listingDateToCalendarDate("2026-01-05T12:00:00.000Z")).toBe(
        "2026-01-05",
      );
    });
  });

  describe("daysAgo", () => {
    it("returns null for empty string", () => {
      expect(daysAgo("")).toBeNull();
    });

    it("returns null for an invalid date", () => {
      expect(daysAgo("not-a-date")).toBeNull();
    });

    it("returns null for today's date", () => {
      const todayStr = today();
      expect(daysAgo(`${todayStr}T12:00:00.000Z`)).toBeNull();
    });

    it("returns null for future date", () => {
      const futureStr = addDays(testDate(today()), 5);
      expect(daysAgo(`${futureStr}T12:00:00.000Z`)).toBeNull();
    });

    it("returns 1 for yesterday", () => {
      const yesterdayStr = addDays(testDate(today()), -1);
      expect(daysAgo(`${yesterdayStr}T12:00:00.000Z`)).toBe(1);
    });

    it("returns correct count for multiple days ago", () => {
      const pastStr = addDays(testDate(today()), -10);
      expect(daysAgo(`${pastStr}T12:00:00.000Z`)).toBe(10);
    });

    testWithSetting(
      "respects timezone when determining past date",
      { timezone: "Asia/Tokyo" },
      () => {
        const todayTokyo = todayInTz("Asia/Tokyo");
        const yesterdayTokyo = addDays(testDate(todayTokyo), -1);
        expect(daysAgo(`${yesterdayTokyo}T16:00:00.000Z`)).toBeNull();
      },
    );
  });

  describe("formatTimeAgo", () => {
    const base = Date.parse("2026-06-15T12:00:00.000Z");

    it("returns null for an unparseable timestamp", () => {
      expect(formatTimeAgo("not-a-date", base)).toBeNull();
    });

    it("returns null for a future timestamp", () => {
      expect(formatTimeAgo("2026-06-15T12:00:01.000Z", base)).toBeNull();
    });

    it("labels a sub-minute span in seconds", () => {
      expect(formatTimeAgo("2026-06-15T11:59:30.000Z", base)).toBe(
        "30 seconds ago",
      );
    });

    it("uses 'now' at zero elapsed", () => {
      expect(formatTimeAgo("2026-06-15T12:00:00.000Z", base)).toBe("now");
    });

    it("uses singular minute at exactly one minute", () => {
      expect(formatTimeAgo("2026-06-15T11:59:00.000Z", base)).toBe(
        "1 minute ago",
      );
    });

    it("pluralises minutes", () => {
      expect(formatTimeAgo("2026-06-15T11:45:00.000Z", base)).toBe(
        "15 minutes ago",
      );
    });

    it("uses singular hour at exactly one hour", () => {
      expect(formatTimeAgo("2026-06-15T11:00:00.000Z", base)).toBe(
        "1 hour ago",
      );
    });

    it("pluralises hours", () => {
      expect(formatTimeAgo("2026-06-15T09:00:00.000Z", base)).toBe(
        "3 hours ago",
      );
    });

    it("uses 'yesterday' at exactly one day", () => {
      expect(formatTimeAgo("2026-06-14T12:00:00.000Z", base)).toBe("yesterday");
    });

    it("pluralises days", () => {
      expect(formatTimeAgo("2026-06-13T12:00:00.000Z", base)).toBe(
        "2 days ago",
      );
    });
  });

  describe("formatDatetimeLabel", () => {
    it("formats ISO datetime as human-readable string", () => {
      const label = formatDatetimeLabel("2026-06-15T14:00:00.000Z");
      assertStringIncludes(label, "Monday 15 June 2026 at 14:00");
    });

    it("pads single-digit hours and minutes", () => {
      const label = formatDatetimeLabel("2026-01-05T09:05:00.000Z");
      assertStringIncludes(label, "Monday 5 January 2026 at 09:05");
    });

    it("handles midnight", () => {
      const label = formatDatetimeLabel("2026-03-01T00:00:00.000Z");
      assertStringIncludes(label, "Sunday 1 March 2026 at 00:00");
    });
  });

  describe("formatDatetimeShort", () => {
    testWithSetting(
      "uses configured timezone (Europe/London BST)",
      { timezone: "Europe/London" },
      () => {
        expect(formatDatetimeShort("2026-04-07T13:00:00.000Z")).toBe(
          "2026-04-07 14:00",
        );
      },
    );

    testWithSetting(
      "uses configured timezone (Europe/London GMT)",
      { timezone: "Europe/London" },
      () => {
        expect(formatDatetimeShort("2026-01-15T09:05:00.000Z")).toBe(
          "2026-01-15 09:05",
        );
      },
    );

    testWithSetting(
      "uses configured timezone (Asia/Tokyo)",
      { timezone: "Asia/Tokyo" },
      () => {
        expect(formatDatetimeShort("2026-06-15T05:30:00.000Z")).toBe(
          "2026-06-15 14:30",
        );
      },
    );
  });
});

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  bookingDayRangeOrNull,
  formatOrdinalDate,
  formatShortDate,
  formatShortDateRange,
} from "#shared/dates/short.ts";
import {
  BookingDateRange,
  DateRange,
  ShortDate,
} from "#templates/components/dates.tsx";

describe("short dates", () => {
  it("formats ordinal dates across all suffix rules", () => {
    expect(formatOrdinalDate("2027-01-01")).toBe("Friday 1st of January 2027");
    expect(formatOrdinalDate("2027-01-02")).toBe(
      "Saturday 2nd of January 2027",
    );
    expect(formatOrdinalDate("2027-01-03")).toBe("Sunday 3rd of January 2027");
    expect(formatOrdinalDate("2027-01-04")).toBe("Monday 4th of January 2027");
    expect(formatOrdinalDate("2027-01-11")).toBe("Monday 11th of January 2027");
    expect(formatOrdinalDate("2027-01-12")).toBe(
      "Tuesday 12th of January 2027",
    );
    expect(formatOrdinalDate("2027-01-13")).toBe(
      "Wednesday 13th of January 2027",
    );
    expect(formatOrdinalDate("2027-01-21")).toBe(
      "Thursday 21st of January 2027",
    );
    expect(formatOrdinalDate("2027-01-22")).toBe("Friday 22nd of January 2027");
    expect(formatOrdinalDate("2027-01-23")).toBe(
      "Saturday 23rd of January 2027",
    );
    expect(formatOrdinalDate("2027-01-31")).toBe("Sunday 31st of January 2027");
  });

  it("formats single dates compactly", () => {
    expect(formatShortDate("2027-01-01")).toBe("1 Jan 27");
    expect(formatShortDate("2026-12-30")).toBe("30 Dec 26");
  });

  it("formats same-day, same-month, same-year, and cross-year ranges", () => {
    expect(formatShortDateRange("2027-01-01", null)).toEqual({
      label: "1 Jan 27",
      title: "Friday 1st of January 2027",
    });
    expect(formatShortDateRange("2027-01-01", "2027-01-01")).toEqual({
      label: "1 Jan 27",
      title: "Friday 1st of January 2027",
    });
    expect(formatShortDateRange("2027-01-01", "2027-01-05")).toEqual({
      label: "1-5 Jan 27",
      title: "Friday 1st of January 2027 to Tuesday 5th of January 2027",
    });
    expect(formatShortDateRange("2027-01-01", "2027-02-05")).toEqual({
      label: "1 Jan - 5 Feb 27",
      title: "Friday 1st of January 2027 to Friday 5th of February 2027",
    });
    expect(formatShortDateRange("2026-12-30", "2027-01-03")).toEqual({
      label: "30 Dec 26 - 3 Jan 27",
      title: "Wednesday 30th of December 2026 to Sunday 3rd of January 2027",
    });
  });

  it("resolves booking periods to inclusive calendar day ranges", () => {
    expect(
      bookingDayRangeOrNull({
        date: "",
        endAt: "2027-01-05T00:00:00.000Z",
        startAt: "2027-01-01T00:00:00.000Z",
      }),
    ).toEqual({ firstDay: "2027-01-01", lastDay: "2027-01-04" });
    expect(
      bookingDayRangeOrNull({
        date: "2027-01-01",
        endAt: null,
        startAt: null,
      }),
    ).toEqual({ firstDay: "2027-01-01", lastDay: null });
    expect(
      bookingDayRangeOrNull({
        date: "2027-01-01T12:00:00.000Z",
        endAt: null,
        startAt: null,
      }),
    ).toEqual({ firstDay: "2027-01-01", lastDay: null });
    expect(
      bookingDayRangeOrNull({ date: "", endAt: null, startAt: null }),
    ).toBeNull();
  });

  it("renders ShortDate, DateRange, and BookingDateRange components", () => {
    expect(String(ShortDate({ date: "2027-01-01" }))).toBe(
      '<time datetime="2027-01-01" title="Friday 1st of January 2027">1 Jan 27</time>',
    );
    expect(
      String(DateRange({ firstDay: "2027-01-01", lastDay: "2027-01-01" })),
    ).toBe(
      '<time datetime="2027-01-01" title="Friday 1st of January 2027">1 Jan 27</time>',
    );
    expect(
      String(DateRange({ firstDay: "2027-01-01", lastDay: "2027-01-05" })),
    ).toBe(
      '<span title="Friday 1st of January 2027 to Tuesday 5th of January 2027">1-5 Jan 27</span>',
    );
    expect(
      String(
        BookingDateRange({
          fallback: "No date",
          period: { date: "", endAt: null, startAt: null },
        }),
      ),
    ).toBe("<span>No date</span>");
    expect(
      String(
        BookingDateRange({
          fallback: "No date",
          period: { date: "2027-01-01", endAt: null, startAt: null },
        }),
      ),
    ).toBe(
      '<time datetime="2027-01-01" title="Friday 1st of January 2027">1 Jan 27</time>',
    );
  });
});

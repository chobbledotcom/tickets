import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  DatePicker,
  type DatePickerDate,
  type DatePickerProps,
  selectableDates,
} from "#templates/date-picker.tsx";
import {
  expectIncludesAll,
  selectOptionLabels,
} from "#test-utils/assertions.ts";

const baseProps: DatePickerProps = {
  ariaLabel: "Select a date",
  clearHref: "/clear",
  dates: [],
  dayHref: (v) => `/go/${v}`,
  monthHref: (m) => `/m/${m}`,
  selected: null,
  today: "2026-03-10",
  viewMonth: null,
};

const render = (overrides: Partial<DatePickerProps> = {}): string =>
  String(DatePicker({ ...baseProps, ...overrides }));

const date = (overrides: Partial<DatePickerDate>): DatePickerDate => ({
  label: "A date",
  selectable: true,
  value: "2026-03-12",
  ...overrides,
});

/** Option labels of the day dropdown only (excludes the month picker). */
const daySelectOptions = (html: string): (string | undefined)[] =>
  selectOptionLabels(html, baseProps.ariaLabel);

describe("DatePicker month resolution", () => {
  it("defaults the displayed month to today's month", () => {
    expect(render()).toMatch(/<option selected[^>]*>March 2026<\/option>/);
  });

  it("derives the displayed month from the selected date", () => {
    const html = render({ selected: "2026-07-15" });
    expect(html).toMatch(/<option selected[^>]*>July 2026<\/option>/);
  });

  it("an explicit view month overrides the selected date's month", () => {
    const html = render({ selected: "2026-07-15", viewMonth: "2026-09" });
    expect(html).toMatch(/<option selected[^>]*>September 2026<\/option>/);
  });
});

describe("DatePicker month select", () => {
  const monthSelect = (html: string): string =>
    html.match(
      /<select[^>]*calendar-month-select[^>]*>([\s\S]*?)<\/select>/,
    )![1]!;

  it("the month label is a nav-select that reads as plain text", () => {
    const html = render();
    assertStringIncludes(html, 'class="calendar-month-select"');
    expect(monthSelect(html)).toContain("<option");
    assertStringIncludes(html, "data-nav-select");
  });

  it("lists every month from five years before to five years after", () => {
    const labels = [
      ...monthSelect(render()).matchAll(/>([^<]+)<\/option>/g),
    ].map((m) => m[1]);
    expect(labels[0]).toBe("January 2021");
    expect(labels[labels.length - 1]).toBe("December 2031");
    expect(labels).toHaveLength(11 * 12);
  });

  it("each month option navigates via monthHref", () => {
    // April 2026 option carries the monthHref value (the arrows use href=).
    assertStringIncludes(render(), 'value="/m/2026-04"');
  });
});

describe("DatePicker month navigation", () => {
  it("links to the previous and next months", () => {
    const html = render();
    expectIncludesAll(html, ['href="/m/2026-02"', 'href="/m/2026-04"']);
  });

  it("navigation arrows have accessible labels", () => {
    const html = render();
    expectIncludesAll(html, [
      'aria-label="Previous month"',
      'aria-label="Next month"',
    ]);
  });

  it("crosses the year boundary when paging forward from December", () => {
    const html = render({ viewMonth: "2026-12" });
    assertStringIncludes(html, 'href="/m/2027-01"');
  });
});

describe("DatePicker grid", () => {
  it("renders Monday-first weekday initials", () => {
    const html = render();
    const initials = [...html.matchAll(/calendar-dow">([^<]+)</g)].map(
      (m) => m[1],
    );
    expect(initials).toEqual(["M", "T", "W", "T", "F", "S", "S"]);
  });

  it("renders selectable dates as links", () => {
    const html = render({ dates: [date({ value: "2026-03-12" })] });
    assertStringIncludes(html, 'href="/go/2026-03-12"');
  });

  it("renders non-selectable dates as plain text, not links", () => {
    const html = render({
      dates: [date({ selectable: false, value: "2026-03-12" })],
    });
    assertStringIncludes(html, '<span class="cal-day">12</span>');
    assert(!html.includes("/go/2026-03-12"));
  });

  it("dates absent from the list are plain text", () => {
    // 2026-03-12 is in the grid but not in `dates`, so it is not a link.
    assertStringIncludes(render(), '<span class="cal-day">12</span>');
  });

  it("marks today within the grid", () => {
    assertStringIncludes(render(), 'class="cal-day cal-day-today">10</span>');
  });

  it("marks the selected date as a link with aria-current", () => {
    const html = render({
      dates: [date({ value: "2026-03-15" })],
      selected: "2026-03-15",
    });
    expectIncludesAll(html, ['aria-current="date"', "cal-day-selected"]);
  });

  it("selectable but unselected days omit aria-current", () => {
    const html = render({ dates: [date({ value: "2026-03-12" })] });
    assert(!html.includes("aria-current"));
  });

  it("shows one extra week of adjacent-month context either side", () => {
    // March 2026: grid runs Mon 16 Feb → Sun 12 Apr (whole weeks + a week each side).
    const html = render();
    expectIncludesAll(html, [
      'class="cal-day cal-day-muted">16</span>',
      // 16 Feb
      'class="cal-day cal-day-muted">12</span>',
    ]); // 12 Apr
  });
});

describe("DatePicker dropdown", () => {
  it("renders a navigable select with a clear option", () => {
    const html = render();
    expectIncludesAll(html, ["data-nav-select", "Select a date"]);
  });

  it("the clear option is selected when nothing is chosen", () => {
    const html = render();
    assertStringIncludes(html, '<option selected value="/clear">Select a date');
  });

  it("the clear option is not selected when a date is chosen", () => {
    const html = render({
      dates: [date({ label: "Pick", value: "2026-03-15" })],
      selected: "2026-03-15",
    });
    assertStringIncludes(html, '<option value="/clear">Select a date');
  });

  it("selectable dates are options linking to their day href", () => {
    const html = render({
      dates: [date({ label: "Pick me", value: "2026-03-15" })],
    });
    assertStringIncludes(
      html,
      '<option value="/go/2026-03-15">Pick me</option>',
    );
  });

  it("the chosen date's option is marked selected", () => {
    const html = render({
      dates: [date({ label: "Pick", value: "2026-03-15" })],
      selected: "2026-03-15",
    });
    assertStringIncludes(html, '<option selected value="/go/2026-03-15">Pick');
  });

  it("non-selectable dates are disabled options", () => {
    const html = render({
      dates: [date({ label: "Closed", selectable: false })],
    });
    assertStringIncludes(html, "<option disabled>Closed</option>");
  });

  it("inserts the clear option between past and future dates", () => {
    const html = render({
      dates: [
        date({ label: "Past", value: "2026-03-01" }),
        date({ label: "Future", value: "2026-03-20" }),
      ],
    });
    expect(daySelectOptions(html)).toEqual(["Past", "Select a date", "Future"]);
  });

  it("appends the clear option when every date is in the past", () => {
    const html = render({
      dates: [
        date({ label: "Past A", value: "2026-03-01" }),
        date({ label: "Past B", value: "2026-03-02" }),
      ],
    });
    expect(daySelectOptions(html)).toEqual([
      "Past A",
      "Past B",
      "Select a date",
    ]);
  });
});

describe("selectableDates", () => {
  it("labels each ISO date with the words a person reads", () => {
    // The deliveries date-nav shape: one entry per stored activity date.
    expect(selectableDates(["2026-03-09", "2026-03-10"])).toEqual([
      {
        label: "Monday 9 March 2026",
        selectable: true,
        value: "2026-03-09",
      },
      {
        label: "Tuesday 10 March 2026",
        selectable: true,
        value: "2026-03-10",
      },
    ]);
  });

  it("returns no picker dates for no dates", () => {
    expect(selectableDates([])).toEqual([]);
  });
});

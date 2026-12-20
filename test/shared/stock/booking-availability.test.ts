import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stockCheckDayOrNull } from "#shared/stock/booking-availability.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

const today = parseDateStringOrThrow("2027-03-14", "the site day");
const check = stockCheckDayOrNull(today, "America/New_York");

it("uses local midnight for fixed listings and keeps calendar dates on their own day", () => {
  const fixed = (date: string) => check({ date, endAt: null, startAt: null });
  expect(fixed("2027-03-14T04:59:59Z")).toBeNull();
  expect(fixed("2027-03-14T05:00:00Z")).toBe(today);
  expect(fixed("2027-03-15T04:00:00Z")).toBe("2027-03-15");
  expect(fixed("2027-03-15")).toBe("2027-03-15");
  expect(fixed("")).toBe(today);
});

it("checks the remaining days of a stay but excludes its end day", () => {
  const daily = (startAt: string, endAt: string | null) =>
    check({ date: "", endAt, startAt });
  expect(daily("2027-03-13T00:00:00Z", "2027-03-14T00:00:00Z")).toBeNull();
  expect(daily("2027-03-13", "2027-03-15")).toBe(today);
  expect(daily("2027-03-13", null)).toBeNull();
  expect(daily("2027-03-15", "2027-03-17")).toBe("2027-03-15");
});

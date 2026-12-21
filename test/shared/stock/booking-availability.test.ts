import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stockWindowOrNull } from "#shared/stock/booking-availability.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

const today = parseDateStringOrThrow("2027-03-14", "the site day");
const check = stockWindowOrNull(today, "America/New_York");

it("uses local midnight for fixed listings and keeps calendar dates on their own day", () => {
  const fixed = (date: string) => check({ date, endAt: null, startAt: null });
  expect(fixed("2027-03-14T04:59:59Z")).toBeNull();
  expect(fixed("2027-03-14T05:00:00Z")).toEqual({
    day: today,
    firstDay: today,
    lastDay: today,
  });
  const monday = {
    day: "2027-03-15",
    firstDay: "2027-03-15",
    lastDay: "2027-03-15",
  };
  expect(fixed("2027-03-15T04:00:00Z")).toEqual(monday);
  expect(fixed("2027-03-15")).toEqual(monday);
  expect(fixed("")).toEqual({ day: today, firstDay: null, lastDay: null });
});

it("checks the remaining days of a stay but excludes its end day", () => {
  const daily = (startAt: string, endAt: string | null) =>
    check({ date: "", endAt, startAt });
  expect(daily("2027-03-13T00:00:00Z", "2027-03-14T00:00:00Z")).toBeNull();
  expect(daily("2027-03-13", "2027-03-15")).toEqual({
    day: today,
    firstDay: today,
    lastDay: today,
  });
  expect(daily("2027-03-13", null)).toBeNull();
  expect(daily("2027-03-15", "2027-03-17")).toEqual({
    day: "2027-03-15",
    firstDay: "2027-03-15",
    lastDay: "2027-03-16",
  });
  expect(daily("2027-03-15", null)).toEqual({
    day: "2027-03-15",
    firstDay: "2027-03-15",
    lastDay: "2027-03-15",
  });
});

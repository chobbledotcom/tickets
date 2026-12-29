import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  availabilityPage,
  reservationChoiceFor,
  StockView,
  stockCheck,
  stockGaps,
  stockWindowOrNull,
} from "#shared/stock/booking-availability.ts";
import { bookingCoverageFor } from "#shared/stock/kit-counts.ts";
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

const line = (bookingId: number, date = "") => {
  const period = { date, endAt: null, startAt: null };
  return {
    ...period,
    attendeeId: 8,
    bookingId,
    listingId: 9,
    quantity: 2,
    window: check(period),
  };
};

it("opens the only current booking and waits for a choice if two qualify", () => {
  const ended = line(1, "2027-03-13");
  const current = line(2);
  const bare = new URLSearchParams("tab=stock");
  expect(stockCheck(bare, [ended])).toEqual({ kind: "idle" });
  expect(stockCheck(bare, [ended, current])).toEqual({
    ...current,
    kind: "check",
    selection: { after: 0, bookingId: 2, mode: "needed", sku: "" },
  });
  const both = [current, line(3)];
  expect(stockCheck(bare, both)).toEqual({ kind: "idle" });
  expect(stockCheck(new URLSearchParams("booking=2&all=1"), both)).toEqual({
    ...current,
    kind: "check",
    selection: { after: 0, bookingId: 2, mode: "all", sku: "" },
  });
});

it("never replaces an invalid stock check with the only current booking", () => {
  const lines = [line(1, "2027-03-13"), line(2)];
  for (const query of ["booking=1", "booking=2&booking=2", "sku=DESK"]) {
    expect(stockCheck(new URLSearchParams(query), lines)).toEqual({
      kind: "invalid",
    });
  }
});

it("keeps the page and encodes an exact SKU as one query value", () => {
  expect(v.parse(StockView, "")).toBe("");
  expect(v.parse(StockView, "after=3")).toBe("after=3");
  expect(v.parse(StockView, "after=03&all=1")).toBe("all=1&after=3");
  expect(v.parse(StockView, "sku=")).toBe("all=1");
  expect(v.parse(StockView, "sku=+DESK%26booking%3D4+")).toBe(
    "sku=DESK%26booking%3D4",
  );
});

it("refuses an ambiguous stock view or a change of booking", () => {
  for (const suffix of [
    "booking=8",
    "other=1",
    "after=0",
    "after=1&after=2",
    "sku=DESK&all=1",
    "after=1&sku=DESK",
    `sku=${"S".repeat(65)}`,
  ]) {
    expect(v.safeParse(StockView, suffix).success).toBe(false);
  }
});

it("adds the direct gap to the pool gap and counts parts from a pool kit", () => {
  const desk = { id: 1, name: "Desk", sku: "D" };
  const lamp = { id: 2, name: "Lamp", sku: "L" };
  const bulb = { id: 3, name: "Bulb", sku: "B" };
  const coverage = bookingCoverageFor(
    [desk, lamp, bulb],
    [{ listingId: 9, quantityRequired: 2, stockItemId: desk.id }],
    [
      {
        accessoryItemId: bulb.id,
        parentItemId: lamp.id,
        quantityRequired: 3,
        requiredInKit: true,
      },
    ],
    [{ listingId: 9, poolId: 4, poolName: "Office", quantityRequired: 5 }],
  );
  const claim = { itemStatus: "available", poolId: 4, quantity: 1 };
  const { needs } = coverage(9, 1, [
    { ...claim, id: 7, stockItemId: desk.id },
    { ...claim, id: 8, stockItemId: lamp.id },
  ]);
  const item = {
    checkoutPeak: null,
    held: 0,
    locationPath: "A",
    needed: true,
    occupied: 0,
    peak: 0,
    quantity: 1,
    revision: 1,
    root: true,
    status: "available",
    trackingMode: "unit",
  } as const;
  const rows = [
    { ...item, ...desk, poolId: 4 },
    { ...item, ...lamp, poolId: 4 },
    { ...item, ...bulb, poolId: null },
    { ...item, id: 4, name: "Chair", poolId: null, sku: "C" },
  ];
  const choice = reservationChoiceFor(rows, []);
  const result = availabilityPage(
    { after: 0, bookingId: 2, mode: "all", sku: "" },
    rows.map((row) => ({ ...row, ...choice(row), reserveKey: null })),
    [],
    stockGaps(needs),
  );
  expect(result.items.map(({ gap, poolName }) => [gap, poolName])).toEqual([
    [5, "Office"],
    [4, "Office"],
    [3, null],
    [0, null],
  ]);
});

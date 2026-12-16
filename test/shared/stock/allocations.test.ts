import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  checkNewAllocationForItem,
  checkOutTransitionRefusal,
  checkTransferHoldForItem,
  planAllocationItems,
} from "#shared/stock/allocation-checks.ts";
import {
  type ActiveAllocationInterval,
  allocationReplayMatches,
  type BookingWindow,
  bookingWindowOf,
  bookingWindowsEqual,
  checkedOutQuantityOf,
  formatRunSheetStockSkus,
  hasManualHold,
  isWindowOverdueOn,
  manualReservationOf,
  peakOverlappingQuantity,
  STOCK_ALLOCATION_FAILURE_STATUS,
  windowCoversDay,
  windowsOverlap,
} from "#shared/stock/allocations.ts";
import {
  listingEditShiftsBookingDates,
  nextFixedDailyDuration,
} from "#shared/stock/listing-schedule.ts";
import type { AllocationCreateStatus } from "#shared/stock/machines.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { stockKitLink, stockMeasureItem } from "#test-utils/stock-fixtures.ts";

const day = (date: number) =>
  parseDateStringOrThrow(`2026-06-${date}`, "test day");
const win = (start: number, end: number) => ({
  endDay: day(end),
  startDay: day(start),
});
const fri = win(12, 13);
const sat = win(13, 14);
const sun = win(14, 15);
const weekend = win(13, 15);
const alloc = (
  quantity: number,
  window: BookingWindow,
  status: AllocationCreateStatus = "reserved",
): ActiveAllocationInterval => ({ quantity, status, window });

const unit = stockMeasureItem(1);
const reserved = stockMeasureItem(1, { status: "reserved" });
const checkedOut = stockMeasureItem(1, { status: "checked_out" });
const repairUnit = stockMeasureItem(1, { status: "maintenance" });
const bulk = stockMeasureItem(2, { quantity: 20, trackingMode: "bulk" });
const unitOut = [alloc(1, sat, "checked_out")];
const bulkOut = [alloc(15, fri, "checked_out")];

describe("stock allocation pure rules", () => {
  it("maps every allocation refusal to its HTTP status", () => {
    expect(STOCK_ALLOCATION_FAILURE_STATUS).toEqual({
      booking_missing: 400,
      booking_no_quantity: 400,
      date_conflict: 409,
      idempotency_conflict: 409,
      insufficient_quantity: 409,
      item_checked_out: 409,
      item_missing: 400,
      item_unavailable: 409,
      kit_blocked: 409,
      kit_quantity_overflow: 409,
      manual_hold: 409,
      not_manual_hold: 409,
      not_yours: 403,
      notFound: 404,
      order_changed: 409,
      quantity_unit: 400,
      refused: 409,
      stale: 409,
    });
  });

  it("uses booking dates or the listing day in the site time zone", () => {
    const windowOf = (
      startAt: string | null,
      endAt: string | null = null,
      listingDate = "",
      timezone = "UTC",
    ) => bookingWindowOf({ endAt, listingDate, startAt }, timezone);
    const start = "2026-06-13T00:00:00Z";
    const end = "2026-06-15T00:00:00.000Z";
    const london = "Europe/London";
    expect(windowOf(start, end, "", london)).toEqual(weekend);
    for (const endAt of [null, "", start]) {
      expect(windowOf(start, endAt)).toEqual(sat);
    }
    for (const startAt of [null, ""]) {
      expect(windowOf(startAt)).toBe(null);
      expect(windowOf(startAt, null, "2026-06-13T23:30:00Z", london)).toEqual(
        sun,
      );
    }
    for (const [startAt, endAt, listingDate, source] of [
      ["not-a-date", null, "", "booking start"],
      [start, "not-a-date", "", "booking end"],
      [null, null, "+010000-01-01T00:00:00Z", "listing"],
    ] as const) {
      expect(() => windowOf(startAt, endAt, listingDate)).toThrow(
        `a stored ${source} date`,
      );
    }
  });

  it("excludes the end day and treats undated bookings as unbounded", () => {
    for (const [left, right, overlap] of [
      [sat, sun, false],
      [sun, sat, false],
      [sat, weekend, true],
      [weekend, sun, true],
      [null, sat, true],
      [sat, null, true],
      [null, null, true],
    ] as const) {
      expect(windowsOverlap(left, right)).toBe(overlap);
    }
    for (const [window, date, covered, overdue] of [
      [weekend, 12, false, false],
      [weekend, 13, true, false],
      [weekend, 14, true, false],
      [weekend, 15, false, true],
      [sat, 13, true, false],
      [sat, 14, false, true],
      [sat, 15, false, true],
      [null, 13, false, false],
      [null, 15, false, false],
    ] as const) {
      const today = day(date);
      expect(windowCoversDay(window, today)).toBe(covered);
      expect(isWindowOverdueOn(window, today)).toBe(overdue);
    }
  });

  it("finds the first peak without adding adjacent reservations", () => {
    const existing = [
      alloc(9, sun),
      alloc(12, sat),
      alloc(5, weekend, "checked_out"),
    ];
    const tied = [alloc(10, sun), alloc(10, sat)];
    const undated = alloc(3, null);
    for (const [rows, target, conflictDay, peak] of [
      [existing, weekend, day(13), 17],
      [tied, weekend, day(13), 10],
      [existing, sun, day(14), 14],
      [existing, win(15, 16), day(15), 0],
      [existing, null, day(13), 17],
      [[...existing, undated], sun, day(14), 17],
      [[undated], null, null, 3],
    ] as const) {
      const result = peakOverlappingQuantity(rows, target);
      expect(result).toEqual({ conflictDay, peak });
    }
    expect(checkedOutQuantityOf(existing)).toBe(5);
  });

  it("checks dates and physical stock before a new allocation", () => {
    const held = [alloc(1, sat)];
    const conflict = { code: "date_conflict", conflictDay: day(13) };
    const unavailable = { code: "item_unavailable" };
    const out = { code: "item_checked_out" };
    const unitOnly = { code: "quantity_unit" };
    const shortage = (
      available: number,
      requested: number,
      conflictDay: DateString | null,
    ) => ({ available, code: "insufficient_quantity", conflictDay, requested });
    const noneLeft = shortage(0, 1, day(13));
    const undated = [alloc(22, null, "checked_out")];
    const repairBulk = { ...bulk, status: "maintenance" } as const;
    const cases = [
      [reserved, held, 1, "reserved", sun, null, false],
      [reserved, held, 1, "reserved", weekend, conflict, false],
      [reserved, [], 1, "reserved", sat, { code: "manual_hold" }, true],
      [reserved, [], 1, "checked_out", sat, { code: "manual_hold" }, true],
      [
        { ...bulk, status: "reserved" },
        [],
        1,
        "reserved",
        sat,
        { code: "manual_hold" },
        true,
      ],
      [checkedOut, unitOut, 1, "reserved", sun, null, false],
      [checkedOut, unitOut, 1, "checked_out", sun, out, false],
      [unit, unitOut, 1, "checked_out", sun, out, false],
      [unit, [], 2, "reserved", sat, unitOnly, false],
      [repairUnit, [], 1, "reserved", sat, unavailable, false],
      [repairBulk, [], 1, "reserved", sat, unavailable, false],
      [
        { ...bulk, status: "reserved" },
        [],
        1,
        "reserved",
        sat,
        unavailable,
        false,
      ],
      [
        { ...bulk, status: "checked_out" },
        [],
        1,
        "checked_out",
        sat,
        unavailable,
        false,
      ],
      [
        bulk,
        [alloc(12, sat)],
        10,
        "reserved",
        weekend,
        shortage(8, 10, day(13)),
        false,
      ],
      [bulk, [alloc(20, sat)], 1, "reserved", sat, noneLeft, false],
      [bulk, [alloc(22, sat)], 1, "reserved", sat, noneLeft, false],
      [bulk, bulkOut, 8, "checked_out", sun, shortage(5, 8, day(14)), false],
      [bulk, undated, 1, "checked_out", null, shortage(0, 1, null), false],
    ] as const;
    for (const [
      item,
      existingActive,
      requestedQuantity,
      targetStatus,
      targetWindow,
      error,
      manualHold,
    ] of cases) {
      const result = checkNewAllocationForItem({
        existingActive,
        item,
        manualHold,
        requestedQuantity,
        targetStatus,
        targetWindow,
      });
      expect(result).toEqual(
        error === null ? { ok: true, value: undefined } : { error, ok: false },
      );
    }
  });

  it("derives manual holds and checks atomic transfer preconditions", () => {
    expect(hasManualHold(reserved, false)).toBe(true);
    expect(hasManualHold(reserved, true)).toBe(false);
    expect(hasManualHold(unit, false)).toBe(false);
    expect(manualReservationOf(reserved, [])).toBe(true);
    expect(manualReservationOf(reserved, [alloc(1, sat)])).toBe(false);
    expect(bookingWindowsEqual(null, null)).toBe(true);
    expect(bookingWindowsEqual(null, sat)).toBe(false);
    expect(bookingWindowsEqual(sat, null)).toBe(false);
    expect(bookingWindowsEqual(sat, sat)).toBe(true);
    expect(bookingWindowsEqual(sat, sun)).toBe(false);

    const revReserved = { ...reserved, revision: 2 };
    const revBulk = {
      ...bulk,
      quantity: 3,
      revision: 4,
      status: "reserved",
    } as const;
    expect(
      checkTransferHoldForItem({
        expectedRevision: 2,
        item: revReserved,
        manualHold: true,
        requestedQuantity: 1,
        targetWindow: sat,
      }),
    ).toEqual({ ok: true, value: undefined });
    expect(
      checkTransferHoldForItem({
        expectedRevision: 2,
        item: revReserved,
        manualHold: true,
        requestedQuantity: 2,
        targetWindow: sat,
      }),
    ).toEqual({ error: { code: "quantity_unit" }, ok: false });
    expect(
      checkTransferHoldForItem({
        expectedRevision: 1,
        item: revReserved,
        manualHold: true,
        requestedQuantity: 1,
        targetWindow: sat,
      }),
    ).toEqual({ error: { code: "stale" }, ok: false });
    expect(
      checkTransferHoldForItem({
        expectedRevision: 2,
        item: revReserved,
        manualHold: false,
        requestedQuantity: 1,
        targetWindow: sat,
      }),
    ).toEqual({ error: { code: "not_manual_hold" }, ok: false });
    expect(
      checkTransferHoldForItem({
        expectedRevision: 4,
        item: revBulk,
        manualHold: true,
        requestedQuantity: 5,
        targetWindow: sat,
      }),
    ).toEqual({
      error: {
        available: 3,
        code: "insufficient_quantity",
        conflictDay: day(13),
        requested: 5,
      },
      ok: false,
    });
  });

  it("checks physical stock before checkout of an existing reservation", () => {
    const cases = [
      [reserved, [alloc(1, sun)], 1, null],
      [checkedOut, unitOut, 1, "item_checked_out"],
      [reserved, unitOut, 1, "item_checked_out"],
      [repairUnit, [], 1, "item_unavailable"],
      [{ ...bulk, status: "damaged" }, [], 5, "item_unavailable"],
      [bulk, bulkOut, 10, "insufficient_quantity"],
      [bulk, bulkOut, 5, null],
    ] as const;
    for (const [item, existingActive, allocationQuantity, expected] of cases) {
      const input = { allocationQuantity, existingActive, item };
      expect(checkOutTransitionRefusal(input)).toBe(expected);
    }
  });

  it("sums both paths to a shared accessory and skips optional ones", () => {
    const kitLinks = [
      stockKitLink(1, 2, { quantityRequired: 2 }),
      stockKitLink(1, 3),
      stockKitLink(2, 4, { quantityRequired: 3 }),
      stockKitLink(3, 4, { quantityRequired: 2 }),
      stockKitLink(1, 5, { quantityRequired: 4, requiredInKit: false }),
    ];
    const request = { kitLinks, quantity: 2, rootItemId: 1 };
    const root = { isAccessory: false, itemId: 1, quantity: 2 };
    expect(planAllocationItems({ ...request, includeKit: false })).toEqual([
      root,
    ]);
    expect(planAllocationItems({ ...request, includeKit: true })).toEqual([
      root,
      { isAccessory: true, itemId: 2, quantity: 4 },
      { isAccessory: true, itemId: 3, quantity: 2 },
      { isAccessory: true, itemId: 4, quantity: 16 },
    ]);
  });

  it("accepts a replay only for the same request and initial creation status", () => {
    const request = {
      listingAttendeeId: 10,
      quantity: 2,
      status: "reserved",
      stockItemId: 5,
    } as const;
    const storedReserved = {
      initialStatus: "reserved",
      listingAttendeeId: 10,
      quantity: 2,
      stockItemId: 5,
    } as const;
    const storedCheckedOut = {
      ...storedReserved,
      initialStatus: "checked_out",
    } as const;
    expect(allocationReplayMatches(storedReserved, request)).toBe(true);
    expect(
      allocationReplayMatches(storedReserved, {
        ...request,
        status: "checked_out",
      }),
    ).toBe(false);
    expect(allocationReplayMatches(storedCheckedOut, request)).toBe(false);
    expect(
      allocationReplayMatches(storedCheckedOut, {
        ...request,
        status: "checked_out",
      }),
    ).toBe(true);
    for (const change of [
      { listingAttendeeId: 11 },
      { stockItemId: 6 },
      { quantity: 3 },
    ]) {
      const replay = { ...request, ...change };
      expect(allocationReplayMatches(storedReserved, replay)).toBe(false);
    }
  });

  it("shows quantities above one on the run sheet", () => {
    expect(
      formatRunSheetStockSkus([
        { quantity: 1, sku: "TENT-01" },
        { quantity: 20, sku: "CHAIR-FOLD" },
      ]),
    ).toBe("TENT-01, CHAIR-FOLD ×20");
    expect(formatRunSheetStockSkus([])).toBe("");
  });

  it("detects only listing schedule edits that shift existing booking days", () => {
    const standard = {
      customisableDays: false,
      date: "2026-06-13T10:00:00Z",
      durationDays: 1,
      listingType: "standard" as const,
    };
    const daily = {
      customisableDays: false,
      date: "",
      durationDays: 2,
      listingType: "daily" as const,
    };
    const customDaily = { ...daily, customisableDays: true };
    const cases = [
      [standard, { date: "2026-06-13T10:00:00.000Z" }, false, "UTC", false],
      [standard, { date: "2026-06-13T18:00:00Z" }, false, "UTC", false],
      [
        standard,
        { date: "2026-06-13T23:30:00Z" },
        false,
        "Europe/London",
        true,
      ],
      [standard, { date: "" }, false, "UTC", true],
      [standard, {}, false, "UTC", false],
      [standard, {}, true, "UTC", true],
      [daily, { durationDays: 2 }, false, "UTC", false],
      [daily, { durationDays: 3 }, false, "UTC", true],
      [customDaily, { durationDays: 5 }, false, "UTC", false],
      [
        customDaily,
        { customisableDays: false, durationDays: 5 },
        false,
        "UTC",
        true,
      ],
    ] as const;
    for (const [stored, input, movingUndated, tz, shifted] of cases) {
      expect(
        listingEditShiftsBookingDates(stored, input, movingUndated, tz),
      ).toBe(shifted);
    }
    expect(
      nextFixedDailyDuration(customDaily, { customisableDays: false }),
    ).toBe(2);
    expect(
      nextFixedDailyDuration(daily, {
        durationDays: 3,
        listingType: "standard",
      }),
    ).toBe(null);
    expect(
      nextFixedDailyDuration(standard, {
        durationDays: 3,
        listingType: "daily",
      }),
    ).toBe(null);
  });
});

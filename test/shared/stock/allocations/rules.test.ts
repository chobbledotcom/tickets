import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  checkNewAllocationForItem,
  checkTransferHoldForItem,
  planAllocationItems,
} from "#shared/stock/allocations/checks.ts";
import { peakOverlappingQuantity } from "#shared/stock/allocations/custody-calendar.ts";
import {
  allocationReplayMatches,
  bookingWindowOf,
  bookingWindowsEqual,
  checkedOutQuantityOf,
  formatRunSheetStockSkus,
  hasManualHold,
  isWindowOverdueOn,
  manualReservationOf,
  STOCK_ALLOCATION_FAILURE_STATUS,
  windowCoversDay,
  windowsOverlap,
} from "#shared/stock/allocations/rules.ts";
import {
  listingEditShiftsBookingDates,
  nextFixedDailyDuration,
} from "#shared/stock/forecast/listing-schedule.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import {
  activeInterval,
  JUNE_SAT,
  JUNE_SUN,
  JUNE_WEEKEND,
  juneDay,
  juneWindow,
  STOCK_CHECK_ITEMS,
  stockKitLink,
} from "#test-utils/stock-fixtures.ts";

const { bulk, bulkOut, checkedOut, repairUnit, reserved, unit, unitOut } =
  STOCK_CHECK_ITEMS;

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
      loss_preview_changed: 409,
      manual_hold: 409,
      not_manual_hold: 409,
      not_yours: 403,
      notFound: 404,
      order_changed: 409,
      quantity_unit: 400,
      refused: 409,
      return_destination_changed: 409,
      stale: 409,
      warehouse_disabled: 403,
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
    expect(windowOf(start, end, "", london)).toEqual(JUNE_WEEKEND);
    for (const endAt of [null, "", start]) {
      expect(windowOf(start, endAt)).toEqual(JUNE_SAT);
    }
    for (const startAt of [null, ""]) {
      expect(windowOf(startAt)).toBe(null);
      expect(windowOf(startAt, null, "2026-06-13T23:30:00Z", london)).toEqual(
        JUNE_SUN,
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
      [JUNE_SAT, JUNE_SUN, false],
      [JUNE_SUN, JUNE_SAT, false],
      [JUNE_SAT, JUNE_WEEKEND, true],
      [JUNE_WEEKEND, JUNE_SUN, true],
      [null, JUNE_SAT, true],
      [JUNE_SAT, null, true],
      [null, null, true],
    ] as const) {
      expect(windowsOverlap(left, right)).toBe(overlap);
    }
    for (const [window, date, covered, overdue] of [
      [JUNE_WEEKEND, 12, false, false],
      [JUNE_WEEKEND, 13, true, false],
      [JUNE_WEEKEND, 14, true, false],
      [JUNE_WEEKEND, 15, false, true],
      [JUNE_SAT, 13, true, false],
      [JUNE_SAT, 14, false, true],
      [JUNE_SAT, 15, false, true],
      [null, 13, false, false],
      [null, 15, false, false],
    ] as const) {
      const today = juneDay(date);
      expect(windowCoversDay(window, today)).toBe(covered);
      expect(isWindowOverdueOn(window, today)).toBe(overdue);
    }
  });

  it("finds the first peak without adding adjacent reservations", () => {
    const existing = [
      activeInterval(9, JUNE_SUN),
      activeInterval(12, JUNE_SAT),
      activeInterval(5, JUNE_WEEKEND, "checked_out"),
    ];
    const tied = [activeInterval(10, JUNE_SUN), activeInterval(10, JUNE_SAT)];
    const undated = activeInterval(3, null);
    for (const [rows, target, conflictDay, peak] of [
      [existing, JUNE_WEEKEND, juneDay(13), 17],
      [tied, JUNE_WEEKEND, juneDay(13), 10],
      [existing, JUNE_SUN, juneDay(14), 14],
      [existing, juneWindow(15, 16), juneDay(15), 0],
      [existing, null, juneDay(13), 17],
      [[...existing, undated], JUNE_SUN, juneDay(14), 17],
      [[undated], null, null, 3],
    ] as const) {
      const result = peakOverlappingQuantity(rows, target);
      expect(result).toEqual({ conflictDay, peak });
    }
    expect(checkedOutQuantityOf(existing)).toBe(5);
  });

  it("checks dates and physical stock before a new allocation", () => {
    const held = [activeInterval(1, JUNE_SAT)];
    const conflict = { code: "date_conflict", conflictDay: juneDay(13) };
    const unavailable = { code: "item_unavailable" };
    const out = { code: "item_checked_out" };
    const unitOnly = { code: "quantity_unit" };
    const shortage = (
      available: number,
      requested: number,
      conflictDay: DateString | null,
    ) => ({ available, code: "insufficient_quantity", conflictDay, requested });
    const noneLeft = shortage(0, 1, juneDay(13));
    const undated = [activeInterval(22, null, "checked_out")];
    const repairBulk = { ...bulk, status: "maintenance" } as const;
    const cases = [
      [reserved, held, 1, "reserved", JUNE_SUN, null, false],
      [reserved, held, 1, "reserved", JUNE_WEEKEND, conflict, false],
      [reserved, [], 1, "reserved", JUNE_SAT, { code: "manual_hold" }, true],
      [reserved, [], 1, "checked_out", JUNE_SAT, { code: "manual_hold" }, true],
      [
        { ...bulk, status: "reserved" },
        [],
        1,
        "reserved",
        JUNE_SAT,
        { code: "manual_hold" },
        true,
      ],
      [checkedOut, unitOut, 1, "reserved", JUNE_SUN, null, false],
      [checkedOut, unitOut, 1, "checked_out", JUNE_SUN, out, false],
      [unit, unitOut, 1, "checked_out", JUNE_SUN, out, false],
      [unit, [], 2, "reserved", JUNE_SAT, unitOnly, false],
      [repairUnit, [], 1, "reserved", JUNE_SAT, unavailable, false],
      [repairBulk, [], 1, "reserved", JUNE_SAT, unavailable, false],
      [
        { ...bulk, status: "reserved" },
        [],
        1,
        "reserved",
        JUNE_SAT,
        unavailable,
        false,
      ],
      [
        { ...bulk, status: "checked_out" },
        [],
        1,
        "checked_out",
        JUNE_SAT,
        unavailable,
        false,
      ],
      [
        bulk,
        [activeInterval(12, JUNE_SAT)],
        10,
        "reserved",
        JUNE_WEEKEND,
        shortage(8, 10, juneDay(13)),
        false,
      ],
      [
        bulk,
        [activeInterval(20, JUNE_SAT)],
        1,
        "reserved",
        JUNE_SAT,
        noneLeft,
        false,
      ],
      [
        bulk,
        [activeInterval(22, JUNE_SAT)],
        1,
        "reserved",
        JUNE_SAT,
        noneLeft,
        false,
      ],
      [
        bulk,
        bulkOut,
        8,
        "checked_out",
        JUNE_SUN,
        shortage(5, 8, juneDay(14)),
        false,
      ],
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
        today: juneDay(13),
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
    expect(manualReservationOf(reserved, [activeInterval(1, JUNE_SAT)])).toBe(
      false,
    );
    expect(bookingWindowsEqual(null, null)).toBe(true);
    expect(bookingWindowsEqual(null, JUNE_SAT)).toBe(false);
    expect(bookingWindowsEqual(JUNE_SAT, null)).toBe(false);
    expect(bookingWindowsEqual(JUNE_SAT, JUNE_SAT)).toBe(true);
    expect(bookingWindowsEqual(JUNE_SAT, JUNE_SUN)).toBe(false);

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
        targetWindow: JUNE_SAT,
      }),
    ).toEqual({ ok: true, value: undefined });
    expect(
      checkTransferHoldForItem({
        expectedRevision: 2,
        item: revReserved,
        manualHold: true,
        requestedQuantity: 2,
        targetWindow: JUNE_SAT,
      }),
    ).toEqual({ error: { code: "quantity_unit" }, ok: false });
    expect(
      checkTransferHoldForItem({
        expectedRevision: 1,
        item: revReserved,
        manualHold: true,
        requestedQuantity: 1,
        targetWindow: JUNE_SAT,
      }),
    ).toEqual({ error: { code: "stale" }, ok: false });
    expect(
      checkTransferHoldForItem({
        expectedRevision: 2,
        item: revReserved,
        manualHold: false,
        requestedQuantity: 1,
        targetWindow: JUNE_SAT,
      }),
    ).toEqual({ error: { code: "not_manual_hold" }, ok: false });
    expect(
      checkTransferHoldForItem({
        expectedRevision: 4,
        item: revBulk,
        manualHold: true,
        requestedQuantity: 5,
        targetWindow: JUNE_SAT,
      }),
    ).toEqual({
      error: {
        available: 3,
        code: "insufficient_quantity",
        conflictDay: juneDay(13),
        requested: 5,
      },
      ok: false,
    });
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

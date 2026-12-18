import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { checkOutTransitionRefusal } from "#shared/stock/allocations/checks.ts";
import {
  extraCustodyCoversDay,
  extraCustodyDays,
  findAllocationCapacityConflict,
  peakOverlappingQuantity,
  sweepCustodyIntervalsFrom,
} from "#shared/stock/allocations/custody-calendar.ts";
import { checkoutBlockers } from "#shared/stock/allocations/handover.ts";
import {
  activeInterval,
  JUNE_FRI,
  JUNE_SAT,
  JUNE_SUN,
  juneDay,
  juneWindow,
  STOCK_CHECK_ITEMS,
  stockMeasureItem,
} from "#test-utils/stock-fixtures.ts";

const {
  bulk: largeBulk,
  bulkOut,
  checkedOut,
  repairUnit,
  reserved,
  unitOut,
} = STOCK_CHECK_ITEMS;
const bulk = stockMeasureItem(2, { quantity: 4, trackingMode: "bulk" });

describe("stock custody calendar pure rules", () => {
  it("names only claims on the blocked day, including overdue and undated loans", () => {
    const today = JUNE_SAT.startDay;
    const row = {
      holds: [],
      id: 1,
      item: bulk,
      quantity: 2,
      sku: "CBL",
      stockItemId: bulk.id,
      today,
    };
    const active = [
      { ...activeInterval(1, JUNE_FRI, "checked_out"), attendeeId: 7, id: 2 },
      { ...activeInterval(2, JUNE_SAT), attendeeId: 8, id: 3 },
      { ...activeInterval(1, JUNE_SUN), attendeeId: 9, id: 4 },
    ];
    const expected = { day: today, reason: "claimed", sku: row.sku };
    expect(checkoutBlockers([{ ...row, active, window: JUNE_SUN }])).toEqual([
      { ...expected, attendeeIds: [7, 8] },
    ]);
    const loan = {
      ...activeInterval(3, null, "checked_out"),
      attendeeId: 10,
      id: 5,
    };
    expect(
      checkoutBlockers([{ ...row, active: [loan], window: null }]),
    ).toEqual([{ ...expected, attendeeIds: [10] }]);
  });

  it("derives extra custody days and checks early, overdue, and past-day rules", () => {
    const thu = juneDay(11);
    expect(extraCustodyDays(JUNE_SAT, thu)).toEqual({
      endDay: juneDay(13),
      kind: "until",
      startDay: thu,
    });
    expect(extraCustodyDays(JUNE_SAT, juneDay(13))).toEqual({ kind: "none" });
    expect(extraCustodyDays(JUNE_SAT, juneDay(14))).toEqual({
      kind: "until_return",
      startDay: juneDay(14),
    });
    expect(extraCustodyDays(null, thu)).toEqual({ kind: "none" });

    expect(extraCustodyCoversDay(JUNE_SAT, thu, thu)).toBe(true);
    expect(extraCustodyCoversDay(JUNE_SAT, thu, juneDay(12))).toBe(true);
    expect(extraCustodyCoversDay(JUNE_SAT, thu, juneDay(13))).toBe(false);
    expect(extraCustodyCoversDay(JUNE_FRI, juneDay(14), juneDay(13))).toBe(
      false,
    );
    expect(extraCustodyCoversDay(JUNE_FRI, juneDay(14), juneDay(14))).toBe(
      true,
    );
    expect(extraCustodyCoversDay(JUNE_FRI, juneDay(14), juneDay(15))).toBe(
      true,
    );
    expect(extraCustodyCoversDay(null, juneDay(14), juneDay(14))).toBe(false);

    // Overdue loan from Friday blocks Sunday onwards on Sunday, never Saturday.
    const overdue = [activeInterval(1, JUNE_FRI, "checked_out")];
    expect(peakOverlappingQuantity(overdue, JUNE_SAT, juneDay(14))).toEqual({
      conflictDay: juneDay(13),
      peak: 0,
    });
    expect(peakOverlappingQuantity(overdue, JUNE_SUN, juneDay(14))).toEqual({
      conflictDay: juneDay(14),
      peak: 1,
    });
    expect(
      peakOverlappingQuantity(overdue, juneWindow(12, 16), juneDay(14)),
    ).toEqual({
      conflictDay: juneDay(12),
      peak: 1,
    });
    expect(peakOverlappingQuantity(overdue, null, juneDay(14))).toEqual({
      conflictDay: juneDay(12),
      peak: 1,
    });

    // Early loan on Saturday occupies Friday..Saturday once, not twice on Saturday.
    const early = [activeInterval(1, JUNE_SAT, "checked_out")];
    expect(peakOverlappingQuantity(early, JUNE_FRI, thu)).toEqual({
      conflictDay: juneDay(12),
      peak: 1,
    });
    expect(peakOverlappingQuantity(early, JUNE_SAT, thu)).toEqual({
      conflictDay: juneDay(13),
      peak: 1,
    });

    // Undated proposal against bounded existing finds the conflicting day.
    expect(
      findAllocationCapacityConflict({
        capacity: 1,
        existing: [activeInterval(1, JUNE_SAT)],
        proposals: [activeInterval(1, null)],
        today: thu,
      }),
    ).toEqual({
      conflictDay: juneDay(13),
      existingUsed: 1,
      proposalRequested: 1,
    });

    // Undated hold plus a future dated reservation emits an initial [today, firstDay) segment.
    expect(
      sweepCustodyIntervalsFrom(
        [activeInterval(1, null), activeInterval(2, JUNE_SAT)],
        thu,
      ),
    ).toEqual([
      { demand: 1, endDay: juneDay(13), startDay: thu },
      { demand: 3, endDay: juneDay(14), startDay: juneDay(13) },
      { demand: 1, endDay: null, startDay: juneDay(14) },
    ]);
  });

  it("refuses early single and batch checkouts when an intervening day is reserved", () => {
    const cases = [
      [
        reserved,
        [activeInterval(1, JUNE_SUN)],
        [activeInterval(1, JUNE_SAT, "checked_out")],
        juneDay(13),
        null,
      ],
      [
        checkedOut,
        unitOut,
        [activeInterval(1, JUNE_SUN, "checked_out")],
        juneDay(13),
        { code: "item_checked_out" },
      ],
      [
        reserved,
        unitOut,
        [activeInterval(1, JUNE_SUN, "checked_out")],
        juneDay(13),
        { code: "item_checked_out" },
      ],
      [
        repairUnit,
        [],
        [activeInterval(1, JUNE_SAT, "checked_out")],
        juneDay(13),
        { code: "item_unavailable" },
      ],
      [
        { ...largeBulk, status: "damaged" },
        [],
        [activeInterval(5, JUNE_SAT, "checked_out")],
        juneDay(13),
        { code: "item_unavailable" },
      ],
      [
        largeBulk,
        bulkOut,
        [activeInterval(10, JUNE_SUN, "checked_out")],
        juneDay(14),
        {
          available: 5,
          code: "insufficient_quantity",
          conflictDay: juneDay(14),
          requested: 10,
        },
      ],
      [
        largeBulk,
        bulkOut,
        [activeInterval(5, JUNE_SUN, "checked_out")],
        juneDay(14),
        null,
      ],
      [
        reserved,
        [activeInterval(1, JUNE_SAT)],
        [activeInterval(1, JUNE_SUN, "checked_out")],
        juneDay(12),
        { code: "date_conflict", conflictDay: juneDay(13) },
      ],
      [
        bulk,
        [activeInterval(1, JUNE_FRI)],
        [
          activeInterval(2, JUNE_SAT, "checked_out"),
          activeInterval(2, JUNE_SUN, "checked_out"),
        ],
        juneDay(11),
        {
          available: 3,
          code: "insufficient_quantity",
          conflictDay: juneDay(12),
          requested: 4,
        },
      ],
      [
        bulk,
        [activeInterval(2, null)],
        [activeInterval(3, null, "checked_out")],
        juneDay(12),
        {
          available: 2,
          code: "insufficient_quantity",
          conflictDay: null,
          requested: 3,
        },
      ],
    ] as const;
    for (const [item, remainingActive, proposals, today, error] of cases) {
      expect(
        checkOutTransitionRefusal({ item, proposals, remainingActive, today }),
      ).toEqual(
        error === null ? { ok: true, value: undefined } : { error, ok: false },
      );
    }
  });
});

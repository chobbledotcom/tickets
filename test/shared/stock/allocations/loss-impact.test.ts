import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  analyzeAllocationLossImpact,
  isPastUnresolvedReservation,
  lossPreviewMessage,
} from "#shared/stock/allocations/loss-impact.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

const D = (s: string) => parseDateStringOrThrow(s, "test date");

const makeWin = (startDay: string, endDay: string) => ({
  endDay: D(endDay),
  startDay: D(startDay),
});

describe("loss-impact analysis", () => {
  it("separates past unresolved reservations while keeping overdue physical loans and undated holds", () => {
    const today = D("2026-12-16");
    expect(
      isPastUnresolvedReservation(
        { status: "reserved", window: makeWin("2026-12-14", "2026-12-16") },
        today,
      ),
    ).toBe(true);
    expect(
      isPastUnresolvedReservation(
        { status: "checked_out", window: makeWin("2026-12-14", "2026-12-15") },
        today,
      ),
    ).toBe(false);
    expect(
      isPastUnresolvedReservation({ status: "reserved", window: null }, today),
    ).toBe(false);

    const impact = analyzeAllocationLossImpact({
      holds: [],
      item: { quantity: 5, sku: "CBL-1", trackingMode: "bulk" },
      losingQuantity: 3,
      remainingActive: [
        {
          id: 6,
          quantity: 1,
          status: "reserved",
          window: makeWin("2026-12-13", "2026-12-14"),
        },
        {
          id: 1,
          quantity: 5,
          status: "reserved",
          window: makeWin("2026-12-14", "2026-12-15"),
        },
        {
          id: 7,
          quantity: 1,
          status: "reserved",
          window: makeWin("2026-12-17", "2026-12-18"),
        },
        {
          id: 2,
          quantity: 1,
          status: "checked_out",
          window: makeWin("2026-12-12", "2026-12-14"),
        },
        { id: 3, quantity: 1, status: "reserved", window: null },
        {
          id: 4,
          quantity: 2,
          status: "reserved",
          window: makeWin("2026-12-19", "2026-12-20"),
        },
        {
          id: 5,
          quantity: 2,
          status: "reserved",
          window: makeWin("2026-12-20", "2026-12-21"),
        },
      ],
      today,
    });

    // Past reservations (ids 1, 6) are separated in ID order.
    expect(impact.pastOrders.map((order) => order.id)).toEqual([1, 6]);
    expect(impact.beforeSupply).toBe(5);
    expect(impact.afterSupply).toBe(2);
    // On Dec 17..18: overdue (1) + undated (1) + id 7 (1) = 3 -> short by 0 before, 1 after.
    // On Dec 19..21: overdue (1) + undated (1) + Sat/Sun reserved (2) = 4 -> short by 0 before, 2 after.
    // Adjacent identical ranges Dec 19-20 and Dec 20-21 merge into one range Dec 19-21!
    expect(impact.affectedRanges).toEqual([
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 3,
        endDay: D("2026-12-18"),
        startDay: D("2026-12-17"),
      },
      {
        afterShortage: 2,
        beforeShortage: 0,
        demand: 4,
        endDay: D("2026-12-21"),
        startDay: D("2026-12-19"),
      },
    ]);
    expect(impact.affectedOrders.map((order) => order.id)).toEqual([
      2, 4, 5, 7,
    ]);
    expect(impact.undatedOrders.map((order) => order.id)).toEqual([3]);
    expect(impact.warning).toEqual({
      affectedCount: 2,
      kind: "bulk_future_shortage",
      sku: "CBL-1",
    });

    const tok1 = lossPreviewMessage({
      impact,
      itemId: 9,
      losingAllocationId: 99,
      losingQuantity: 3,
      losingRevision: 2,
      sku: "CBL-1",
      today,
    });
    const tok2 = lossPreviewMessage({
      impact,
      itemId: 9,
      losingAllocationId: 99,
      losingQuantity: 3,
      losingRevision: 2,
      sku: "CBL-1",
      today: D("2026-12-17"),
    });
    expect(tok1).not.toBe(tok2);
  });

  it("reviews only the holds that overlap a shortage, without contact details", () => {
    const today = D("2026-12-16");
    const hold = {
      firstDay: today,
      id: 2,
      lastDay: D("2026-12-19"),
      quantity: 1,
      revision: 1,
      stockItemId: 8,
    };
    const other = { ...hold, id: 1 };
    const privateHold = { ...hold, heldFor: "Private recipient" };
    const impact = analyzeAllocationLossImpact({
      holds: [privateHold, { ...hold, id: 3, lastDay: today }, other],
      item: { quantity: 5, sku: "LEAD", trackingMode: "bulk" },
      losingQuantity: 2,
      remainingActive: [
        {
          id: 6,
          quantity: 2,
          status: "reserved",
          window: makeWin("2026-12-19", "2026-12-21"),
        },
      ],
      today,
    });
    expect(impact.affectedHolds).toEqual([other, hold]);
    expect(impact.affectedRanges).toEqual([
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 4,
        endDay: D("2026-12-20"),
        startDay: D("2026-12-19"),
      },
    ]);
  });

  it("compares before and after when a shortage already existed and handles undated/open-ended spans", () => {
    const today = D("2026-12-16");
    // Only undated hold (no dated boundaries at all) -> unbounded range (startDay: null, endDay: null).
    const undatedOnly = analyzeAllocationLossImpact({
      holds: [],
      item: { quantity: 1, sku: "UNIT-1", trackingMode: "unit" },
      losingQuantity: 1,
      remainingActive: [
        { id: 10, quantity: 1, status: "reserved", window: null },
      ],
      today,
    });
    expect(undatedOnly.affectedRanges).toEqual([
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 1,
        endDay: null,
        startDay: null,
      },
    ]);
    expect(undatedOnly.undatedOrders.map((order) => order.id)).toEqual([10]);
    expect(undatedOnly.warning).toEqual({
      affectedCount: 1,
      kind: "unit_future_reservations",
      sku: "UNIT-1",
    });

    // No remaining active rows -> no warning and empty ranges.
    const emptyUnit = analyzeAllocationLossImpact({
      holds: [],
      item: { quantity: 1, sku: "UNIT-1", trackingMode: "unit" },
      losingQuantity: 1,
      remainingActive: [],
      today,
    });
    expect(emptyUnit.affectedRanges).toEqual([]);
    expect(emptyUnit.warning).toBeNull();

    // Checked-out undated loan spans from today onwards (`from` span with endDay: null),
    // alongside an existing pre-loss shortage on one day and a non-overlapping later day.
    const openEnded = analyzeAllocationLossImpact({
      holds: [],
      item: { quantity: 3, sku: "CBL-2", trackingMode: "bulk" },
      losingQuantity: 1,
      remainingActive: [
        { id: 20, quantity: 2, status: "checked_out", window: null },
        {
          id: 21,
          quantity: 2,
          status: "reserved",
          window: makeWin("2026-12-18", "2026-12-19"),
        },
        {
          id: 22,
          quantity: 1,
          status: "reserved",
          window: makeWin("2026-12-16", "2026-12-17"),
        },
        {
          id: 23,
          quantity: 1,
          status: "reserved",
          window: makeWin("2026-12-22", "2026-12-23"),
        },
      ],
      today,
    });
    expect(openEnded.affectedRanges).toEqual([
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 3,
        endDay: D("2026-12-17"),
        startDay: D("2026-12-16"),
      },
      {
        afterShortage: 2,
        beforeShortage: 1,
        demand: 4,
        endDay: D("2026-12-19"),
        startDay: D("2026-12-18"),
      },
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 3,
        endDay: D("2026-12-23"),
        startDay: D("2026-12-22"),
      },
    ]);
    // Also check a bulk loss with zero shortage produces null warning.
    const noShort = analyzeAllocationLossImpact({
      holds: [],
      item: { quantity: 5, sku: "CBL-2", trackingMode: "bulk" },
      losingQuantity: 1,
      remainingActive: [
        {
          id: 30,
          quantity: 2,
          status: "reserved",
          window: makeWin("2026-12-18", "2026-12-19"),
        },
      ],
      today,
    });
    expect(noShort.warning).toBeNull();
  });

  it("handles open-ended future overload ranges when demand stays above afterSupply indefinitely", () => {
    const today = D("2026-12-16");
    const impact = analyzeAllocationLossImpact({
      holds: [],
      item: { quantity: 2, sku: "CBL-3", trackingMode: "bulk" },
      losingQuantity: 1,
      remainingActive: [
        { id: 40, quantity: 2, status: "checked_out", window: null },
        {
          id: 41,
          quantity: 1,
          status: "reserved",
          window: makeWin("2026-12-15", "2026-12-17"),
        },
      ],
      today,
    });
    expect(impact.affectedRanges).toEqual([
      {
        afterShortage: 2,
        beforeShortage: 1,
        demand: 3,
        endDay: D("2026-12-17"),
        startDay: D("2026-12-16"),
      },
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 2,
        endDay: null,
        startDay: D("2026-12-17"),
      },
    ]);
    expect(impact.affectedOrders.map((order) => order.id)).toEqual([41]);
    expect(impact.undatedOrders).toEqual([
      { id: 40, quantity: 2, status: "checked_out", window: null },
    ]);
  });
});

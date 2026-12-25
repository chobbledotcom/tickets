import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  analyzeLossImpact,
  type LossAllocationRow,
  type LossHold,
  lossPreviewMessage,
} from "#shared/stock/loss-impact.ts";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const d = (value: string) => value as DateString;
const TODAY = d("2026-12-16");

const alloc = (
  id: number,
  quantity: number,
  firstDay: string | null,
  lastDay: string | null,
  status: LossAllocationRow["status"] = "reserved",
): LossAllocationRow => ({
  firstDay: firstDay === null ? null : d(firstDay),
  id,
  lastDay: lastDay === null ? null : d(lastDay),
  quantity,
  status,
});

const hold = (
  id: number,
  quantity: number,
  firstDay: string,
  lastDay: string,
): LossHold => ({
  firstDay: d(firstDay),
  id,
  lastDay: d(lastDay),
  quantity,
  revision: 1,
});

describe("loss impact analysis", () => {
  it("separates past unresolved reservations from upcoming demand", () => {
    const impact = analyzeLossImpact({
      holds: [hold(9, 1, "2026-12-15", "2026-12-16")],
      item: { quantity: 1, sku: "SEP-0", trackingMode: "unit" },
      losingQuantity: 1,
      remainingActive: [
        alloc(1, 1, "2026-12-14", "2026-12-15", "reserved"),
        alloc(2, 1, "2026-12-14", "2026-12-16", "reserved"),
        alloc(3, 1, "2026-12-14", "2026-12-15", "checked_out"),
        alloc(4, 1, null, null, "reserved"),
      ],
      today: TODAY,
    });
    expect(impact.pastOrders).toEqual([
      alloc(1, 1, "2026-12-14", "2026-12-15", "reserved"),
    ]);
    expect(impact.affectedOrders.map((row) => row.id)).toEqual([2, 3]);
    expect(impact.undatedOrders.map((row) => row.id)).toEqual([4]);
    expect(impact.affectedHolds.map((row) => row.id)).toEqual([9]);
  });

  it("computes batch shortages, merges identical adjacent plateaus, and excludes unaffected holds", () => {
    const impact = analyzeLossImpact({
      holds: [
        hold(3, 1, "2026-12-19", "2026-12-20"),
        hold(4, 1, "2026-12-12", "2026-12-15"),
        hold(5, 1, "2026-12-25", "2026-12-26"),
      ],
      item: { quantity: 5, sku: "CBL-5", trackingMode: "bulk" },
      losingQuantity: 3,
      remainingActive: [
        alloc(10, 5, "2026-12-14", "2026-12-15", "reserved"),
        alloc(20, 2, "2026-12-19", "2026-12-20", "reserved"),
        alloc(21, 3, "2026-12-21", "2026-12-21", "reserved"),
        alloc(30, 1, "2026-12-22", "2026-12-22", "reserved"),
      ],
      today: TODAY,
    });
    expect(impact).toEqual({
      affectedHolds: [hold(3, 1, "2026-12-19", "2026-12-20")],
      affectedOrders: [
        alloc(20, 2, "2026-12-19", "2026-12-20"),
        alloc(21, 3, "2026-12-21", "2026-12-21"),
      ],
      affectedRanges: [
        {
          afterShortage: 1,
          beforeShortage: 0,
          demand: 3,
          firstDay: d("2026-12-19"),
          lastDay: d("2026-12-21"),
        },
      ],
      afterSupply: 2,
      beforeSupply: 5,
      pastOrders: [alloc(10, 5, "2026-12-14", "2026-12-15")],
      undatedOrders: [],
      warning: {
        affectedCount: 1,
        kind: "bulk_future_shortage",
        sku: "CBL-5",
      },
    });
  });

  it("keeps overdue loans ongoing, handles undated-only demand, and separates distinct ranges", () => {
    const undatedOnly = analyzeLossImpact({
      holds: [],
      item: { quantity: 2, sku: "KIT-1", trackingMode: "bulk" },
      losingQuantity: 2,
      remainingActive: [alloc(7, 1, null, null, "reserved")],
      today: TODAY,
    });
    expect(undatedOnly.affectedRanges).toEqual([
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 1,
        firstDay: null,
        lastDay: null,
      },
    ]);
    expect(undatedOnly.undatedOrders).toEqual([alloc(7, 1, null, null)]);
    expect(undatedOnly.afterSupply).toBe(0);

    const mixed = analyzeLossImpact({
      holds: [],
      item: { quantity: 4, sku: "MIX-1", trackingMode: "bulk" },
      losingQuantity: 2,
      remainingActive: [
        alloc(1, 1, null, null, "reserved"),
        alloc(2, 2, "2026-12-14", "2026-12-15", "checked_out"),
        alloc(3, 1, "2026-12-17", "2026-12-18", "checked_out"),
        alloc(4, 1, "2026-12-20", "2026-12-21", "reserved"),
      ],
      today: TODAY,
    });
    expect(mixed.affectedRanges).toEqual([
      {
        afterShortage: 2,
        beforeShortage: 0,
        demand: 4,
        firstDay: d("2026-12-16"),
        lastDay: d("2026-12-18"),
      },
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 3,
        firstDay: d("2026-12-19"),
        lastDay: d("2026-12-19"),
      },
      {
        afterShortage: 2,
        beforeShortage: 0,
        demand: 4,
        firstDay: d("2026-12-20"),
        lastDay: d("2026-12-21"),
      },
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 3,
        firstDay: d("2026-12-22"),
        lastDay: null,
      },
    ]);
    expect(mixed.warning).toEqual({
      affectedCount: 2,
      kind: "bulk_future_shortage",
      sku: "MIX-1",
    });
  });

  it("handles empty demand, undated gap before dated range, and unit warnings", () => {
    const empty = analyzeLossImpact({
      holds: [],
      item: { quantity: 1, sku: "MIC-1", trackingMode: "unit" },
      losingQuantity: 1,
      remainingActive: [],
      today: TODAY,
    });
    expect(empty.warning).toBe(null);
    expect(empty.affectedRanges).toEqual([]);

    const unitWithFuture = analyzeLossImpact({
      holds: [hold(2, 1, "2026-12-15", "2026-12-17")],
      item: { quantity: 1, sku: "MIC-2", trackingMode: "unit" },
      losingQuantity: 1,
      remainingActive: [
        alloc(1, 1, "2026-12-19", "2026-12-20", "reserved"),
        alloc(3, 1, "2026-12-10", "2026-12-11", "reserved"),
      ],
      today: TODAY,
    });
    expect(unitWithFuture.warning).toEqual({
      affectedCount: 2,
      kind: "unit_future_reservations",
      sku: "MIC-2",
    });

    const bulkWithGap = analyzeLossImpact({
      holds: [],
      item: { quantity: 3, sku: "GAP-1", trackingMode: "bulk" },
      losingQuantity: 3,
      remainingActive: [
        alloc(1, 1, null, null, "reserved"),
        alloc(2, 1, "2026-12-18", "2026-12-18", "reserved"),
      ],
      today: TODAY,
    });
    expect(bulkWithGap.affectedRanges).toEqual([
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 1,
        firstDay: d("2026-12-16"),
        lastDay: d("2026-12-17"),
      },
      {
        afterShortage: 2,
        beforeShortage: 0,
        demand: 2,
        firstDay: d("2026-12-18"),
        lastDay: d("2026-12-18"),
      },
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 1,
        firstDay: d("2026-12-19"),
        lastDay: null,
      },
    ]);

    const message = lossPreviewMessage({
      impact: empty,
      itemId: 5,
      losingAllocationId: 9,
      losingQuantity: 1,
      losingRevision: 2,
      sku: "MIC-1",
      today: TODAY,
    });
    expect(JSON.parse(message)).toEqual({
      impact: empty,
      itemId: 5,
      losingAllocationId: 9,
      losingQuantity: 1,
      losingRevision: 2,
      sku: "MIC-1",
      today: TODAY,
    });
  });

  it("handles existing shortages, exact full loss, broken bulk supply, unsorted ids, and max dates", () => {
    const bulkNoWarning = analyzeLossImpact({
      holds: [],
      item: { quantity: 5, sku: "AMP-1", trackingMode: "bulk" },
      losingQuantity: 1,
      remainingActive: [alloc(1, 2, "2026-12-18", "2026-12-18", "reserved")],
      today: TODAY,
    });
    expect(bulkNoWarning.warning).toBe(null);
    expect(bulkNoWarning.affectedRanges).toEqual([]);

    const exactFullLoss = analyzeLossImpact({
      holds: [],
      item: { quantity: 5, sku: "AMP-2", trackingMode: "bulk" },
      losingQuantity: 5,
      remainingActive: [alloc(1, 1, "2026-12-18", "2026-12-18", "reserved")],
      today: TODAY,
    });
    expect(exactFullLoss.afterSupply).toBe(0);
    expect(exactFullLoss.warning).toEqual({
      affectedCount: 1,
      kind: "bulk_future_shortage",
      sku: "AMP-2",
    });

    expect(() =>
      analyzeLossImpact({
        holds: [],
        item: { quantity: 1, sku: "AMP-3", trackingMode: "bulk" },
        losingQuantity: 5,
        remainingActive: [],
        today: TODAY,
      }),
    ).toThrow("Lost quantity 5 exceeds item quantity 1");

    const alreadyShort = analyzeLossImpact({
      holds: [],
      item: { quantity: 3, sku: "SHRT-1", trackingMode: "bulk" },
      losingQuantity: 2,
      remainingActive: [alloc(1, 4, "2026-12-18", "2026-12-18", "reserved")],
      today: TODAY,
    });
    expect(alreadyShort.affectedRanges).toEqual([
      {
        afterShortage: 3,
        beforeShortage: 1,
        demand: 4,
        firstDay: d("2026-12-18"),
        lastDay: d("2026-12-18"),
      },
    ]);

    const unchangedShortage = analyzeLossImpact({
      holds: [],
      item: { quantity: 3, sku: "SHRT-2", trackingMode: "bulk" },
      losingQuantity: 0,
      remainingActive: [alloc(1, 5, "2026-12-18", "2026-12-18", "reserved")],
      today: TODAY,
    });
    expect(unchangedShortage.affectedRanges).toEqual([]);
    expect(unchangedShortage.warning).toBe(null);

    const dueTodayLoan = analyzeLossImpact({
      holds: [
        hold(9, 1, "2026-12-20", "2026-12-20"),
        hold(2, 1, "2026-12-20", "2026-12-20"),
      ],
      item: { quantity: 3, sku: "DUE-1", trackingMode: "bulk" },
      losingQuantity: 2,
      remainingActive: [
        alloc(8, 1, "2026-12-14", "2026-12-16", "checked_out"),
        alloc(3, 1, "2026-12-17", "2026-12-17", "reserved"),
        alloc(4, 2, "2026-12-18", "9999-12-31", "reserved"),
      ],
      today: TODAY,
    });
    expect(dueTodayLoan.affectedHolds.map((h) => h.id)).toEqual([2, 9]);
    expect(dueTodayLoan.affectedOrders.map((o) => o.id)).toEqual([4]);
    expect(dueTodayLoan.affectedRanges).toEqual([
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 2,
        firstDay: d("2026-12-18"),
        lastDay: d("2026-12-19"),
      },
      {
        afterShortage: 3,
        beforeShortage: 1,
        demand: 4,
        firstDay: d("2026-12-20"),
        lastDay: d("2026-12-20"),
      },
      {
        afterShortage: 1,
        beforeShortage: 0,
        demand: 2,
        firstDay: d("2026-12-21"),
        lastDay: null,
      },
    ]);

    const unitNoConflict = analyzeLossImpact({
      holds: [],
      item: { quantity: 1, sku: "MIC-3", trackingMode: "unit" },
      losingQuantity: 1,
      remainingActive: [alloc(1, 1, "2026-12-14", "2026-12-15", "checked_out")],
      today: TODAY,
    });
    expect(unitNoConflict.warning).toBe(null);
    expect(unitNoConflict.affectedOrders).toEqual([
      alloc(1, 1, "2026-12-14", "2026-12-15", "checked_out"),
    ]);

    const nonOverlapping = analyzeLossImpact({
      holds: [hold(2, 1, "2026-12-20", "2026-12-20")],
      item: { quantity: 3, sku: "SEP-1", trackingMode: "bulk" },
      losingQuantity: 2,
      remainingActive: [
        alloc(1, 2, "2026-12-17", "2026-12-17", "reserved"),
        alloc(3, 1, "2026-12-18", "2026-12-18", "reserved"),
        alloc(4, 1, "2026-12-19", "2026-12-19", "reserved"),
      ],
      today: TODAY,
    });
    expect(nonOverlapping.affectedOrders).toEqual([
      alloc(1, 2, "2026-12-17", "2026-12-17"),
    ]);
    expect(nonOverlapping.affectedHolds).toEqual([]);
  });

  it("validates loss preview date pairs and conflict codes at the wire boundary", () => {
    const base = {
      affected_holds: [],
      affected_orders: [],
      affected_ranges: [],
      after_supply: 0,
      before_supply: 1,
      lost_quantity: 1,
      past_orders: [],
      preview_token: "vGl8yyfYgX3DSv69jIQFQ/6mGAvE50i00UaypYZn0rA=",
      reservation_id: 1,
      revision: 1,
      sku: "MIC-1",
      stock_item_id: 2,
      undated_orders: [],
    };
    const schema = reservationApi.reviewLoss.responseSchema;
    expect(v.safeParse(schema, base).success).toBe(true);
    const invalidOrder = (
      first_day: string | null,
      last_day: string | null,
    ) => ({ first_day, id: 1, last_day, quantity: 1, status: "reserved" });
    const invalidRange = (
      first_day: string | null,
      last_day: string | null,
    ) => ({
      after_shortage: 1,
      before_shortage: 0,
      demand: 1,
      first_day,
      last_day,
    });
    const invalidPayloads = [
      {
        ...base,
        affected_holds: [
          {
            first_day: "2026-12-20",
            id: 1,
            last_day: "2026-12-19",
            quantity: 1,
            revision: 1,
          },
        ],
      },
      { ...base, affected_orders: [invalidOrder("2026-12-20", null)] },
      { ...base, affected_orders: [invalidOrder(null, "2026-12-20")] },
      { ...base, affected_orders: [invalidOrder("2026-12-21", "2026-12-20")] },
      { ...base, affected_ranges: [invalidRange(null, "2026-12-20")] },
      { ...base, affected_ranges: [invalidRange("2026-12-21", "2026-12-20")] },
    ];
    for (const payload of invalidPayloads) {
      expect(v.safeParse(schema, payload).success).toBe(false);
    }
    expect(
      v.safeParse(reservationApi.markLost.conflictSchema, {
        code: "loss_preview_changed",
        error: "changed",
        reservations: [],
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(reservationApi.markLost.conflictSchema, {
        code: "other",
        error: "bad",
        reservations: [],
      }).success,
    ).toBe(false);
  });
});

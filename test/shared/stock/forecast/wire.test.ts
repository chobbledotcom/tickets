import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  parseForecastRangeParams,
  StockForecastResponseSchema,
  upcomingWeekendRange,
} from "#shared/stock/forecast/wire.ts";
import { testDate } from "#test-utils/dates.ts";

const today = testDate("2026-06-12");

const rangeParams = (from: string | null, to: string | null) =>
  parseForecastRangeParams(
    new URLSearchParams([
      ...(from === null ? [] : [["from", from]]),
      ...(to === null ? [] : [["to", to]]),
    ]),
    today,
  );

describe("stock forecast wire rules", () => {
  const summary = StockForecastResponseSchema.entries;
  const { alerts, resources } = summary.days.item.entries;
  const resource = resources.item.entries;

  it("defaults to 14 days from today or the requested start", () => {
    for (const [from, to, start, end] of [
      [null, null, today, "2026-06-25"],
      ["2026-06-13", "", "2026-06-13", "2026-06-26"],
      ["", "2026-06-14", today, "2026-06-14"],
      [" 2026-06-13 ", " 2026-06-13 ", "2026-06-13", "2026-06-13"],
    ] as const) {
      expect(rangeParams(from, to)).toEqual({
        ok: true,
        value: { from: start, to: end },
      });
    }
  });

  it("accepts 90 inclusive days but refuses 91 days and multi-year ranges", () => {
    const from = "2026-06-01";
    expect(rangeParams(from, "2026-08-29")).toEqual({
      ok: true,
      value: { from, to: "2026-08-29" },
    });
    for (const to of ["2026-08-30", "2026-09-01", "2126-06-01"]) {
      expect(rangeParams(from, to)).toEqual({
        error: "range_too_long",
        ok: false,
      });
    }
  });

  it("distinguishes invalid dates from reversed ranges", () => {
    for (const [from, to, error] of [
      ["2026-02-30", "2026-03-01", "invalid_date"],
      ["2026-02-30", "", "invalid_date"],
      ["2026-06-13", "2026-02-30", "invalid_date"],
      ["2026-06-15", "2026-06-14", "range_inverted"],
    ] as const) {
      expect(rangeParams(from, to)).toEqual({ error, ok: false });
    }
    expect(
      parseForecastRangeParams(
        new URLSearchParams("from=2026-06-13&from=2026-06-14"),
        today,
      ),
    ).toEqual({ error: "invalid_date", ok: false });
  });

  it("includes today in the weekend on Saturday and Sunday", () => {
    for (const [date, from, to] of [
      ["2026-06-12", "2026-06-13", "2026-06-14"],
      ["2026-06-13", "2026-06-13", "2026-06-14"],
      ["2026-06-14", "2026-06-14", "2026-06-14"],
      ["2026-06-15", "2026-06-20", "2026-06-21"],
    ] as const) {
      expect(upcomingWeekendRange(testDate(date))).toEqual({ from, to });
    }
  });

  it("accepts each alert and resource kind but rejects an empty kind", () => {
    const alert = alerts.item.entries;
    for (const kind of [
      "out_of_service_assigned",
      "overdue_return",
      "refunded_with_stock",
    ]) {
      expect(v.is(alert.kind, kind)).toBe(true);
    }
    expect(v.is(alert.kind, "")).toBe(false);
    expect(v.is(resource.kind, "pool")).toBe(true);
    expect(v.is(resource.kind, "item")).toBe(true);
    expect(v.is(resource.kind, "")).toBe(false);
    expect(v.is(alert.stock_item_id, null)).toBe(true);
    expect(v.is(alert.sku, null)).toBe(true);
    expect(v.is(resource.sku, null)).toBe(true);
  });

  it("allows zero counts but not negative counts", () => {
    for (const count of [
      summary.alert_count,
      summary.bookings_needing_stock,
      summary.out_of_service_items,
      summary.shortage_days,
      summary.undated_active_allocations,
      resource.allocated,
      resource.needed,
      resource.out_of_service,
      resource.shortage,
      resource.spare,
      resource.unassigned,
      resource.usable_supply,
    ]) {
      expect(v.is(count, 0)).toBe(true);
      expect(v.is(count, -1)).toBe(false);
    }
  });
});

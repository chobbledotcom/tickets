/** Pure unit tests for forecast date-range parsing, presets, and wire schema. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  DEFAULT_FORECAST_DAYS,
  MAX_FORECAST_DAYS,
  parseForecastRange,
  StockForecastResponseSchema,
  upcomingWeekendRange,
} from "#shared/stock/forecast-wire.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

const day = (text: string) => parseDateStringOrThrow(text, "test day");

describe("stock forecast wire rules", () => {
  it("parses default, explicit, and invalid date ranges", () => {
    const today = day("2026-06-12"); // Friday
    const def = parseForecastRange(null, null, today);
    expect(def.ok).toBe(true);
    if (def.ok) {
      expect(def.value.from).toBe(day("2026-06-12"));
      expect(def.value.to).toBe(day("2026-06-25"));
      expect(def.value.days.length).toBe(DEFAULT_FORECAST_DAYS);
    }

    const fromOnly = parseForecastRange("2026-06-13", "", today);
    expect(fromOnly.ok).toBe(true);
    if (fromOnly.ok) {
      expect(fromOnly.value.from).toBe(day("2026-06-13"));
      expect(fromOnly.value.days.length).toBe(DEFAULT_FORECAST_DAYS);
    }

    const toOnly = parseForecastRange("", "2026-06-14", today);
    expect(toOnly.ok).toBe(true);
    if (toOnly.ok) {
      expect(toOnly.value.from).toBe(today);
      expect(toOnly.value.to).toBe(day("2026-06-14"));
    }

    expect(parseForecastRange("2026-02-30", "2026-03-01", today)).toEqual({
      error: "invalid_date",
      ok: false,
    });
    expect(parseForecastRange("2026-02-30", "", today)).toEqual({
      error: "invalid_date",
      ok: false,
    });
    expect(parseForecastRange("2026-06-13", "2026-02-30", today)).toEqual({
      error: "invalid_date",
      ok: false,
    });
    expect(parseForecastRange("2026-06-15", "2026-06-14", today)).toEqual({
      error: "range_inverted",
      ok: false,
    });
    expect(parseForecastRange("2026-06-01", "2026-09-01", today)).toEqual({
      error: "range_too_long",
      ok: false,
    });
    const maxAllowed = parseForecastRange("2026-06-01", "2026-08-29", today);
    expect(maxAllowed.ok).toBe(true);
    if (maxAllowed.ok) {
      expect(maxAllowed.value.days.length).toBe(MAX_FORECAST_DAYS);
    }
  });

  it("computes the upcoming weekend preset from every weekday", () => {
    expect(upcomingWeekendRange(day("2026-06-12"))).toEqual({
      from: day("2026-06-13"),
      to: day("2026-06-14"),
    });
    expect(upcomingWeekendRange(day("2026-06-13"))).toEqual({
      from: day("2026-06-13"),
      to: day("2026-06-14"),
    });
    expect(upcomingWeekendRange(day("2026-06-14"))).toEqual({
      from: day("2026-06-14"),
      to: day("2026-06-14"),
    });
    expect(upcomingWeekendRange(day("2026-06-15"))).toEqual({
      from: day("2026-06-20"),
      to: day("2026-06-21"),
    });
  });

  it("validates forecast wire payloads including zero counts, alert kinds, and resource kinds", () => {
    const sampleAlert = {
      attendee_id: 1,
      attendee_name: "Alice",
      kind: "out_of_service_assigned",
      listing_attendee_id: 10,
      sku: "TENT-01",
      stock_item_id: 2,
    };
    const samplePool = {
      allocated: 0,
      id: 1,
      kind: "pool",
      name: "3m Bell Tent",
      needed: 0,
      out_of_service: 0,
      shortage: 0,
      sku: null,
      spare: 0,
      unassigned: 0,
      usable_supply: 0,
    };
    const sampleDay = {
      alerts: [
        sampleAlert,
        {
          attendee_id: 2,
          attendee_name: "Bob",
          kind: "overdue_return",
          listing_attendee_id: 11,
          sku: null,
          stock_item_id: null,
        },
        {
          attendee_id: 3,
          attendee_name: "Carol",
          kind: "refunded_with_stock",
          listing_attendee_id: 12,
          sku: null,
          stock_item_id: null,
        },
      ],
      date: "2026-06-13",
      resources: [
        samplePool,
        {
          allocated: 0,
          id: 2,
          kind: "item",
          name: "Chairs",
          needed: 0,
          out_of_service: 0,
          shortage: 0,
          sku: "CHAIR-01",
          spare: 0,
          unassigned: 0,
          usable_supply: 0,
        },
      ],
      unassigned_bookings: [],
    };
    const basePayload = {
      alert_count: 0,
      bookings_needing_stock: 0,
      days: [sampleDay],
      from: "2026-06-13",
      out_of_service_items: 0,
      shortage_days: 0,
      to: "2026-06-13",
      undated_active_allocations: 0,
    };
    expect(v.safeParse(StockForecastResponseSchema, basePayload).success).toBe(
      true,
    );
    expect(
      v.safeParse(StockForecastResponseSchema, {
        ...basePayload,
        days: [{ ...sampleDay, alerts: [{ ...sampleAlert, kind: "" }] }],
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(StockForecastResponseSchema, {
        ...basePayload,
        days: [{ ...sampleDay, resources: [{ ...samplePool, kind: "" }] }],
      }).success,
    ).toBe(false);
  });
});

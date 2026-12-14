// effects: pure
/** Query range parsing, presets, and wire schema for the stock forecast. */

import * as v from "valibot";
import { addDays, dateRange } from "#shared/dates.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { PositiveWholeNumber } from "#shared/stock/primitives.ts";
import {
  type DateString,
  parseDateString,
} from "#shared/validation/date-string.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

/** Default forecast horizon in calendar days (Today + 13 days). */
export const DEFAULT_FORECAST_DAYS = 14;

/** Maximum allowed forecast horizon per request. */
export const MAX_FORECAST_DAYS = 90;

export type ForecastRangeFailure =
  | "invalid_date"
  | "range_inverted"
  | "range_too_long";

/** Validate and expand `[from, to]` forecast date query parameters. When both
 *  are absent, defaults to `[today, today + 13]`. */
export const parseForecastRange = (
  fromRaw: string | null,
  toRaw: string | null,
  today: DateString,
): Result<
  {
    readonly days: readonly DateString[];
    readonly from: DateString;
    readonly to: DateString;
  },
  ForecastRangeFailure
> => {
  const fromText = fromRaw?.trim() ?? "";
  const toText = toRaw?.trim() ?? "";
  const from = fromText === "" ? today : parseDateString(fromText);
  const to =
    toText === ""
      ? from === null
        ? null
        : addDays(from, DEFAULT_FORECAST_DAYS - 1)
      : parseDateString(toText);
  if (from === null || to === null) return errorResult("invalid_date");
  if (from > to) return errorResult("range_inverted");
  const days = dateRange(from, to);
  if (days.length > MAX_FORECAST_DAYS) return errorResult("range_too_long");
  return okResult({ days, from, to });
};

/** Compute the upcoming weekend `(Saturday, Sunday)` preset from `today`. */
export const upcomingWeekendRange = (
  today: DateString,
): { readonly from: DateString; readonly to: DateString } => {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  if (weekday === 0) return { from: today, to: today };
  const daysToSat = 6 - weekday;
  const saturday = addDays(today, daysToSat);
  return { from: saturday, to: addDays(saturday, 1) };
};

/* jscpd:ignore-start -- static schema declarations */
const NonNegativeWholeNumber = integerAtLeast(0);

/** Wire shape for `GET /api/admin/warehouse/forecast`. */
export const StockForecastResponseSchema = v.object({
  alert_count: NonNegativeWholeNumber,
  bookings_needing_stock: NonNegativeWholeNumber,
  days: v.array(
    v.object({
      alerts: v.array(
        v.object({
          attendee_id: PositiveWholeNumber,
          attendee_name: v.string(),
          kind: v.picklist([
            "out_of_service_assigned",
            "overdue_return",
            "refunded_with_stock",
          ]),
          listing_attendee_id: PositiveWholeNumber,
          sku: v.nullable(v.string()),
          stock_item_id: v.nullable(PositiveWholeNumber),
        }),
      ),
      date: v.string(),
      resources: v.array(
        v.object({
          allocated: NonNegativeWholeNumber,
          id: PositiveWholeNumber,
          kind: v.picklist(["item", "pool"]),
          name: v.string(),
          needed: NonNegativeWholeNumber,
          out_of_service: NonNegativeWholeNumber,
          shortage: NonNegativeWholeNumber,
          sku: v.nullable(v.string()),
          spare: NonNegativeWholeNumber,
          unassigned: NonNegativeWholeNumber,
          usable_supply: NonNegativeWholeNumber,
        }),
      ),
      unassigned_bookings: v.array(
        v.object({
          attendee_id: PositiveWholeNumber,
          attendee_name: v.string(),
          listing_attendee_id: PositiveWholeNumber,
          listing_name: v.string(),
          unassigned_count: PositiveWholeNumber,
        }),
      ),
    }),
  ),
  from: v.string(),
  out_of_service_items: NonNegativeWholeNumber,
  shortage_days: NonNegativeWholeNumber,
  to: v.string(),
  undated_active_allocations: NonNegativeWholeNumber,
});
/* jscpd:ignore-end */

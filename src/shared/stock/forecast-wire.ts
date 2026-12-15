// effects: pure
/** Query range parsing, presets, and wire schema for the stock forecast. */

import * as v from "valibot";
import { addDays, utcWeekday, wholeDaysBetween } from "#shared/dates.ts";
import {
  paramSpec,
  readParam,
  SingleTextParamSchema,
} from "#shared/param-faults.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { StockResourceKindSchema } from "#shared/stock/demand.ts";
import { ForecastAlertKindSchema } from "#shared/stock/forecast.ts";
import {
  NonNegativeWholeNumber,
  PositiveWholeNumber,
} from "#shared/stock/primitives.ts";
import {
  type DateString,
  IsoDateSchema,
  parseDateString,
} from "#shared/validation/date-string.ts";

/** Default forecast horizon in calendar days (Today + 13 days). */
export const DEFAULT_FORECAST_DAYS = 14;

/** Maximum allowed forecast horizon per request. */
export const MAX_FORECAST_DAYS = 90;

export type ForecastRangeFailure =
  | "invalid_date"
  | "range_inverted"
  | "range_too_long";

type ForecastRange = { readonly from: DateString; readonly to: DateString };

const singleDateParam = paramSpec(SingleTextParamSchema, "");

/** Check the inclusive limit before the loader builds the list of days. */
export const parseForecastRange = (
  fromRaw: string | null,
  toRaw: string | null,
  today: DateString,
): Result<ForecastRange, ForecastRangeFailure> => {
  const fromText = fromRaw?.trim() ?? "";
  const toText = toRaw?.trim() ?? "";
  const from = fromText === "" ? today : parseDateString(fromText);
  if (from === null) return errorResult("invalid_date");
  const to =
    toText === ""
      ? addDays(from, DEFAULT_FORECAST_DAYS - 1)
      : parseDateString(toText);
  if (to === null) return errorResult("invalid_date");
  if (from > to) return errorResult("range_inverted");
  return wholeDaysBetween(from, to) >= MAX_FORECAST_DAYS
    ? errorResult("range_too_long")
    : okResult({ from, to });
};

/** Parse `from` and `to` query parameters for the stock forecast, rejecting
 *  repeated values as an invalid date. */
export const parseForecastRangeParams = (
  params: URLSearchParams,
  today: DateString,
): Result<ForecastRange, ForecastRangeFailure> => {
  const fromParam = readParam(params, "from", singleDateParam);
  const toParam = readParam(params, "to", singleDateParam);
  return fromParam.ok && toParam.ok
    ? parseForecastRange(fromParam.value, toParam.value, today)
    : errorResult("invalid_date");
};

/** Compute the upcoming weekend `(Saturday, Sunday)` preset from `today`. */
export const upcomingWeekendRange = (today: DateString): ForecastRange => {
  const weekday = utcWeekday(today);
  if (weekday === 0) return { from: today, to: today };
  const daysToSat = 6 - weekday;
  const saturday = addDays(today, daysToSat);
  return { from: saturday, to: addDays(saturday, 1) };
};

/* jscpd:ignore-start -- static schema declarations */
const ForecastAlertSchema = v.object({
  attendee_id: PositiveWholeNumber,
  attendee_name: v.string(),
  kind: ForecastAlertKindSchema,
  listing_attendee_id: PositiveWholeNumber,
  sku: v.nullable(v.string()),
  stock_item_id: v.nullable(PositiveWholeNumber),
});

/** Wire shape for `GET /api/admin/warehouse/forecast`. */
export const StockForecastResponseSchema = v.object({
  alert_count: NonNegativeWholeNumber,
  bookings_needing_stock: NonNegativeWholeNumber,
  days: v.array(
    v.object({
      alerts: v.array(ForecastAlertSchema),
      date: IsoDateSchema,
      resources: v.array(
        v.object({
          allocated: NonNegativeWholeNumber,
          id: PositiveWholeNumber,
          kind: StockResourceKindSchema,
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
  from: IsoDateSchema,
  out_of_service_items: NonNegativeWholeNumber,
  shortage_days: NonNegativeWholeNumber,
  to: IsoDateSchema,
  undated_active_allocations: NonNegativeWholeNumber,
  undated_alerts: v.array(ForecastAlertSchema),
});
/* jscpd:ignore-end */

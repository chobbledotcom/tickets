/** Warehouse stock and customer demand for the selected days. */

import { pick } from "@std/collections/pick";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { readBatchPrimary } from "#db/read.ts";
import {
  among,
  and,
  type Expr,
  equal,
  greaterThan,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  activeAllocationRowsQuery,
  customerBookingFields,
  customerBookingRows,
  dailyBookingOverlapsRange,
  holdsActiveAllocations,
} from "#db/stock/allocation-guards.ts";
import { withAttendeeName } from "#db/stock/allocation-reads.ts";
import { hasRef } from "#db/stock/anomaly-helpers.ts";
import { stockCatalogLinkReads } from "#db/stock/listing-links.ts";
import { unique } from "#fp";
import { addDays, dateRange } from "#shared/dates.ts";
import { bookingWindowOf } from "#shared/stock/allocations.ts";
import {
  computeStockForecast,
  type StockForecast,
} from "#shared/stock/forecast.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const hasStockLink = (listingId: Expr<number>) =>
  or(
    hasRef(tables.stock_pool_listings, (link) => link.listingId, listingId),
    hasRef(tables.stock_item_listings, (link) => link.listingId, listingId),
  );

/** Encrypted standard listing dates cannot be filtered in SQL, so read only
 *  stock-linked standard listings first and filter their decrypted days in JS. */
const stockLinkedStandardListings = () =>
  from(tables.listings)
    .where((listing) => [
      equal(listing.listingType, "standard"),
      hasStockLink(listing.id),
    ])
    .pick("date", "id");

/** Active stock can be overdue or undated, outside the selected days.
 *  Bookings without active stock only affect the forecast when their listing
 *  links stock items or pools and falls inside the selected day range. */
const forecastBookings = (
  start: DateString,
  end: DateString,
  standardListingIds: readonly number[],
) =>
  customerBookingRows()
    .where((line) => [
      greaterThan(line.quantity, 0),
      or(
        and(
          hasStockLink(line.listingId),
          or(
            dailyBookingOverlapsRange(line, {
              maxEndExclusive: addDays(end, 1),
              minStart: start,
            }),
            and(
              equal(line.startAt, null),
              among(line.listingId, standardListingIds),
            ),
          ),
        ),
        holdsActiveAllocations(line),
      ),
    ])
    .select((line) => ({
      ...customerBookingFields(line),
      refunded: refundedForBooking(refundedRowOf(line)),
    }));

/** Decrypt only the attendees that actually appear in visible alerts or
 *  unassigned bookings, pinned to the primary to match the forecast read. */
const hydrateForecastNames = async (
  forecast: StockForecast,
  privateKey: CryptoKey,
): Promise<StockForecast> => {
  const ids = unique([
    ...forecast.undatedAlerts.map((alert) => alert.attendeeId),
    ...forecast.days.flatMap((day) => [
      ...day.alerts.map((alert) => alert.attendeeId),
      ...day.unassignedBookings.map((booking) => booking.attendeeId),
    ]),
  ]);
  if (ids.length === 0) return forecast;
  const names = await getAttendeeNamesByIds(ids, privateKey, { primary: true });
  const withName = withAttendeeName(names);
  return {
    ...forecast,
    days: forecast.days.map((day) => ({
      ...day,
      alerts: day.alerts.map(withName),
      unassignedBookings: day.unassignedBookings.map(withName),
    })),
    undatedAlerts: forecast.undatedAlerts.map(withName),
  };
};

export const loadStockForecastData = async (input: {
  readonly from: DateString;
  readonly privateKey: CryptoKey;
  readonly to: DateString;
  readonly today: DateString;
}): Promise<StockForecast> => {
  const [
    items,
    poolLinks,
    itemLinks,
    kitLinks,
    pools,
    allocations,
    standardListings,
  ] = await readBatchPrimary([
    from(tables.stock_items)
      .sortedBy("id")
      .pick(
        "id",
        "name",
        "poolId",
        "quantity",
        "sku",
        "status",
        "trackingMode",
      ),
    ...stockCatalogLinkReads(),
    activeAllocationRowsQuery().pick(
      "listingAttendeeId",
      "quantity",
      "status",
      "stockItemId",
    ),
    stockLinkedStandardListings(),
  ]);
  const timezone = settingsRead.timezone;
  const matchingStandardIds = standardListings
    .filter((listing) => {
      const window = bookingWindowOf(
        { endAt: null, listingDate: listing.date, startAt: null },
        timezone,
      );
      return (
        window !== null &&
        window.startDay >= input.from &&
        window.startDay <= input.to
      );
    })
    .map((listing) => listing.id);
  const [rows] = await readBatchPrimary([
    forecastBookings(input.from, input.to, matchingStandardIds),
  ]);
  const bookings = rows.map((row) => ({
    ...pick(row, ["attendeeId", "listingId", "listingName", "quantity"]),
    attendeeName: "",
    listingAttendeeId: row.id,
    refunded: Boolean(row.refunded),
    window: bookingWindowOf(row, timezone),
  }));
  const forecast = computeStockForecast({
    allocations,
    bookings,
    days: dateRange(input.from, input.to),
    itemLinks,
    items,
    kitLinks,
    poolLinks,
    pools,
    today: input.today,
  });
  return hydrateForecastNames(forecast, input.privateKey);
};

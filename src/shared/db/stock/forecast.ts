/** Warehouse stock and customer demand for the selected days. */

import { pick } from "@std/collections/pick";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { readBatchPrimary } from "#db/read.ts";
import {
  and,
  atLeast,
  atMost,
  equal,
  greaterThan,
  notEqual,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  activeAllocationRowsQuery,
  customerBookingFields,
  customerBookingRows,
  holdsActiveAllocations,
} from "#db/stock/allocation-guards.ts";
import { hasRef } from "#db/stock/anomaly-helpers.ts";
import { stockCatalogLinkReads } from "#db/stock/listing-links.ts";
import { requiredMapValue, unique } from "#fp";
import { dateRange } from "#shared/dates.ts";
import { bookingWindowOf } from "#shared/stock/allocations.ts";
import {
  computeStockForecast,
  type StockForecast,
} from "#shared/stock/forecast.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const hasStockLink = (line: Node<"listing_attendees">) =>
  or(
    hasRef(
      tables.stock_pool_listings,
      (link) => link.listingId,
      line.listingId,
    ),
    hasRef(
      tables.stock_item_listings,
      (link) => link.listingId,
      line.listingId,
    ),
  );

/** Active stock can be overdue or undated, outside the selected days.
 *  Bookings without active stock only affect the forecast when their listing
 *  links stock items or pools. */
const forecastBookings = (start: DateString, end: DateString) =>
  customerBookingRows()
    .where((line) => [
      greaterThan(line.quantity, 0),
      or(
        and(
          hasStockLink(line),
          or(
            and(
              atMost(line.startAt, `${end}T23:59:59.999Z`),
              or(
                and(
                  equal(line.endAt, null),
                  atLeast(line.startAt, `${start}T00:00:00Z`),
                ),
                greaterThan(line.endAt, `${start}T00:00:00Z`),
              ),
            ),
            and(
              equal(line.startAt, null),
              notEqual<string>(line.listing.date, ""),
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
  const ids = unique(
    forecast.days.flatMap((day) => [
      ...day.alerts.map((alert) => alert.attendeeId),
      ...day.unassignedBookings.map((booking) => booking.attendeeId),
    ]),
  );
  if (ids.length === 0) return forecast;
  const names = await getAttendeeNamesByIds(ids, privateKey, { primary: true });
  const nameOf = (attendeeId: number) => requiredMapValue(names, attendeeId);
  return {
    ...forecast,
    days: forecast.days.map((day) => ({
      ...day,
      alerts: day.alerts.map((alert) => ({
        ...alert,
        attendeeName: nameOf(alert.attendeeId),
      })),
      unassignedBookings: day.unassignedBookings.map((booking) => ({
        ...booking,
        attendeeName: nameOf(booking.attendeeId),
      })),
    })),
  };
};

export const loadStockForecastData = async (input: {
  readonly from: DateString;
  readonly privateKey: CryptoKey;
  readonly to: DateString;
  readonly today: DateString;
}): Promise<StockForecast> => {
  const [items, poolLinks, itemLinks, kitLinks, pools, allocations, rows] =
    await readBatchPrimary([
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
      forecastBookings(input.from, input.to),
    ]);
  const timezone = settingsRead.timezone;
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

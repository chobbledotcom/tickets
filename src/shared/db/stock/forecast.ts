/** Warehouse stock and customer demand for the selected days. */

import { pick } from "@std/collections";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { readBatchPrimary } from "#db/read.ts";
import {
  and,
  atMost,
  equal,
  greaterThan,
  notEqual,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  activeAllocationRowsQuery,
  customerBookingFields,
  customerBookingRows,
  holdsActiveAllocations,
} from "#db/stock/allocation-guards.ts";
import { withAllocationAttendeeNames } from "#db/stock/allocation-reads.ts";
import { stockCatalogLinkReads } from "#db/stock/listing-links.ts";
import { dateRange } from "#shared/dates.ts";
import { bookingWindowOf } from "#shared/stock/allocations.ts";
import {
  computeStockForecast,
  type StockForecast,
} from "#shared/stock/forecast.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** Active stock can be overdue or undated, outside the selected days. */
const forecastBookings = (start: DateString, end: DateString) =>
  customerBookingRows()
    .where((line) => [
      greaterThan(line.quantity, 0),
      or(
        and(
          atMost(line.startAt, `${end}T23:59:59.999Z`),
          or(
            equal(line.endAt, null),
            greaterThan(line.endAt, `${start}T00:00:00Z`),
          ),
        ),
        and(equal(line.startAt, null), notEqual<string>(line.listing.date, "")),
        holdsActiveAllocations(line),
      ),
    ])
    .select((line) => ({
      ...customerBookingFields(line),
      refunded: refundedForBooking(refundedRowOf(line)),
    }));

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
  const named = await withAllocationAttendeeNames(rows, input.privateKey);
  const timezone = settingsRead.timezone;
  const bookings = named.map((row) => ({
    ...pick(row, [
      "attendeeId",
      "attendeeName",
      "listingId",
      "listingName",
      "quantity",
    ]),
    listingAttendeeId: row.id,
    refunded: Boolean(row.refunded),
    window: bookingWindowOf(row, timezone),
  }));
  return computeStockForecast({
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
};

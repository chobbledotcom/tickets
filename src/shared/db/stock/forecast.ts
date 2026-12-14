/**
 * Database loader for the future-day stock forecast (`/admin/stock/forecast`
 * and `GET /api/admin/warehouse/forecast`).
 */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
import {
  BOOKING_ROW,
  refundedFromLedger,
  refundedRowOf,
} from "#db/attendees/select.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, sql, sqlList, typedSql } from "#db/sql.ts";
import { activeAllocationRowsQuery } from "#db/stock/allocation-guards.ts";
import { stockCatalogLinkReads } from "#db/stock/listing-links.ts";
import { requiredMapValue } from "#fp";
import { dateRange } from "#shared/dates.ts";
import { bookingWindowOf } from "#shared/stock/allocations.ts";
import {
  computeStockForecast,
  type ForecastBooking,
  type StockForecast,
} from "#shared/stock/forecast.ts";
import { ACTIVE_ALLOCATION_STATUSES } from "#shared/stock/machines.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type ForecastBookingRow = {
  readonly attendee_id: number;
  readonly end_at: string | null;
  readonly listing_attendee_id: number;
  readonly listing_id: number;
  readonly quantity: number;
  readonly refunded: number;
  readonly start_at: string | null;
};

/** Load live warehouse and booking data for `[from, to]` and compute the
 *  day-by-day stock forecast. */
export const loadStockForecastData = async (input: {
  readonly from: DateString;
  readonly privateKey: CryptoKey;
  readonly to: DateString;
  readonly today: DateString;
}): Promise<StockForecast> => {
  const days = dateRange(input.from, input.to);
  const rangeStart = `${input.from}T00:00:00Z`;
  const rangeEnd = `${input.to}T23:59:59.999Z`;
  const bookingRowsStmt = typedSql<RowsStatement<ForecastBookingRow>>(
    sql`SELECT listingAttendee.id AS listing_attendee_id,
               listingAttendee.attendee_id,
               listingAttendee.listing_id,
               listingAttendee.quantity,
               listingAttendee.start_at,
               listingAttendee.end_at,
               ${refundedFromLedger(refundedRowOf(BOOKING_ROW))}
          FROM listing_attendees AS listingAttendee
          INNER JOIN attendees AS attendee
            ON attendee.id = listingAttendee.attendee_id
          INNER JOIN listings AS listing
            ON listing.id = listingAttendee.listing_id
         WHERE attendee.kind = ${ATTENDEE_KIND}
           AND listingAttendee.quantity > 0
           AND (
             (listingAttendee.start_at IS NOT NULL
               AND listingAttendee.start_at <= ${rangeEnd}
               AND (listingAttendee.end_at IS NULL OR listingAttendee.end_at > ${rangeStart}))
             OR (listingAttendee.start_at IS NULL AND listing.date <> '')
             OR EXISTS (
               SELECT 1 FROM stock_allocations AS activeAlloc
                WHERE activeAlloc.listing_attendee_id = listingAttendee.id
                  AND activeAlloc.status IN (${sqlList(ACTIVE_ALLOCATION_STATUSES)})
             )
           )`,
  );

  const [
    items,
    poolLinks,
    itemLinks,
    kitLinks,
    pools,
    allocations,
    bookingRows,
    listings,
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
    bookingRowsStmt,
    from(tables.listings).pick("date", "id", "name"),
  ]);

  const listingById = new Map(listings.map((listing) => [listing.id, listing]));
  const attendeeIds = [...new Set(bookingRows.map((row) => row.attendee_id))];
  const attendeeNames =
    attendeeIds.length === 0
      ? new Map<number, string>()
      : await getAttendeeNamesByIds(attendeeIds, input.privateKey);
  const timezone = settingsRead.timezone;

  const bookings: ForecastBooking[] = bookingRows.map((row) => {
    const listing = requiredMapValue(listingById, row.listing_id);
    return {
      attendeeId: row.attendee_id,
      attendeeName: requiredMapValue(attendeeNames, row.attendee_id),
      listingAttendeeId: row.listing_attendee_id,
      listingId: row.listing_id,
      listingName: listing.name,
      quantity: row.quantity,
      refunded: Number(row.refunded) === 1,
      window: bookingWindowOf({
        endAt: row.end_at,
        listingDate: listing.date,
        startAt: row.start_at,
        timezone,
      }),
    };
  });

  return computeStockForecast({
    allocations,
    bookings,
    days,
    itemLinks,
    items,
    kitLinks,
    poolLinks,
    pools,
    today: input.today,
  });
};

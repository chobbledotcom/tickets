/** Warehouse stock and customer demand for the selected days. */

import { pick } from "@std/collections/pick";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { decryptAttendeeNames } from "#db/attendees/queries.ts";
import { sealedContactsOf } from "#db/attendees/reads.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { type TxScope, withReadSnapshot } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import {
  among,
  and,
  atLeast,
  type Condition,
  type Expr,
  equal,
  greaterThan,
  lessThan,
  or,
} from "#db/select/expression.ts";
import { from, fromWhereEqual } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { activeAllocationRowsQuery } from "#db/stock/allocation-guards.ts";
import { withAttendeeName } from "#db/stock/allocation-reads.ts";
import {
  STOCK_SUPPLY_COLUMNS,
  stockCatalogLinkReads,
} from "#db/stock/listing-links.ts";
import { fieldById, requiredMapValue, unique, uniqueBy } from "#fp";
import { addDays, dateRange } from "#shared/dates.ts";
import { bookingWindowOf } from "#shared/stock/allocations.ts";
import {
  computeStockForecast,
  type StockForecast,
} from "#shared/stock/forecast.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import { listingCalendarDay } from "#shared/stock/listing-schedule.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const poolLinksForListing = fromWhereEqual(
  tables.stock_pool_listings,
  (link) => link.listingId,
);
const itemLinksForListing = fromWhereEqual(
  tables.stock_item_listings,
  (link) => link.listingId,
);

const hasStockLink = (listingId: Expr<number>) =>
  or(
    poolLinksForListing(listingId).exists(),
    itemLinksForListing(listingId).exists(),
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

const forecastCustomerLines = () =>
  from(tables.listing_attendees, { attendee: {} }).where((line) => [
    equal(line.attendee.kind, ATTENDEE_KIND),
    greaterThan(line.quantity, 0),
  ]);

const forecastLineBaseSelect = (line: Node<"listing_attendees">) => ({
  ...pick(line, [
    "attendeeId",
    "endAt",
    "id",
    "listingId",
    "quantity",
    "startAt",
  ]),
  refunded: refundedForBooking(refundedRowOf(line)),
});

/** Read forecast bookings in one batch of four indexed queries.
 *  Covers active rows by ID, matching standard rows, and single-day or
 *  multi-day daily rows via `idx_listing_attendees_listing_end_start`. */
const readForecastBookings = async (
  tx: TxScope,
  params: {
    readonly activeBookingRowIds: readonly number[];
    readonly from: DateString;
    readonly matchingStandardIds: readonly number[];
    readonly standardDateById: ReadonlyMap<number, string>;
    readonly stockLinkedListingIds: readonly number[];
    readonly to: DateString;
  },
) => {
  const minStart = `${params.from}T00:00:00Z`;
  const maxEndExclusive = `${addDays(params.to, 1)}T00:00:00Z`;
  const forecastLinesWhere = (
    predicate: (line: Node<"listing_attendees">) => readonly Condition[],
  ) => forecastCustomerLines().where(predicate).select(forecastLineBaseSelect);
  const dailyLinesWhere = (
    extra: (line: Node<"listing_attendees">) => readonly Condition[],
  ) =>
    forecastLinesWhere((line) => [
      among(line.listingId, params.stockLinkedListingIds),
      ...extra(line),
      lessThan(line.startAt, maxEndExclusive),
    ]);
  const [activeRows, standardRows, singleDayRows, multiDayRows] =
    await readBatchOn(tx, [
      forecastCustomerLines()
        .leftJoin("listing", tables.listings, (line) =>
          and(
            equal(line.listingId, line.listing.id),
            equal(line.startAt, null),
          ),
        )
        .where((line) => among(line.id, params.activeBookingRowIds))
        .select((line) => ({
          ...forecastLineBaseSelect(line),
          listingDate: line.listing.date,
        })),
      forecastLinesWhere((line) => [
        among(line.listingId, params.matchingStandardIds),
        equal(line.startAt, null),
      ]),
      dailyLinesWhere((line) => [
        equal(line.endAt, null),
        atLeast(line.startAt, minStart),
      ]),
      dailyLinesWhere((line) => [greaterThan(line.endAt, minStart)]),
    ]);
  const withNullDate = <Row extends object>(row: Row) => ({
    ...row,
    listingDate: null as string | null,
  });
  const rows = [
    ...activeRows,
    ...standardRows.map((row) => ({
      ...row,
      listingDate: requiredMapValue(params.standardDateById, row.listingId),
    })),
    ...singleDayRows.map(withNullDate),
    ...multiDayRows.map(withNullDate),
  ];
  return uniqueBy((row: (typeof rows)[number]) => row.id)(rows);
};

const visibleAttendees = (forecast: StockForecast) =>
  unique([
    ...forecast.undatedAlerts.map((alert) => alert.attendeeId),
    ...forecast.days.flatMap((day) => [
      ...day.alerts.map((alert) => alert.attendeeId),
      ...day.unassignedBookings.map((booking) => booking.attendeeId),
    ]),
  ]);

const hydrateForecastNames = (
  forecast: StockForecast,
  names: ReadonlyMap<number, string>,
  listingNames: ReadonlyMap<number, string>,
  listingIdByBooking: ReadonlyMap<number, number>,
): StockForecast => {
  const withName = withAttendeeName(names);
  return {
    ...forecast,
    days: forecast.days.map((day) => ({
      ...day,
      alerts: day.alerts.map(withName),
      unassignedBookings: day.unassignedBookings.map((booking) => ({
        ...withName(booking),
        listingName: requiredMapValue(
          listingNames,
          requiredMapValue(listingIdByBooking, booking.listingAttendeeId),
        ),
      })),
    })),
    undatedAlerts: forecast.undatedAlerts.map(withName),
  };
};

const readForecast = async (
  tx: TxScope,
  input: { from: DateString; to: DateString },
) => {
  const [
    items,
    poolLinks,
    itemLinks,
    kitLinks,
    pools,
    allocations,
    standardListings,
  ] = await readBatchOn(tx, [
    from(tables.stock_items)
      .sortedBy("id")
      .pick(...STOCK_SUPPLY_COLUMNS),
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
      const day = listingCalendarDay(listing.date, timezone);
      return day !== undefined && day >= input.from && day <= input.to;
    })
    .map((listing) => listing.id);
  const rows = await readForecastBookings(tx, {
    activeBookingRowIds: unique(
      allocations.map((alloc) => alloc.listingAttendeeId),
    ),
    from: input.from,
    matchingStandardIds,
    standardDateById: fieldById("date")(standardListings),
    stockLinkedListingIds: unique([
      ...poolLinks.map((link) => link.listingId),
      ...itemLinks.map((link) => link.listingId),
    ]),
    to: input.to,
  });
  return { allocations, itemLinks, items, kitLinks, poolLinks, pools, rows };
};

type ForecastRequest = {
  readonly from: DateString;
  readonly privateKey: () => Promise<CryptoKey>;
  readonly to: DateString;
  readonly today: DateString;
};

const forecastOn = async (tx: TxScope, input: ForecastRequest) => {
  const { rows, ...stock } = await readForecast(tx, input);
  const timezone = settingsRead.timezone;
  const bookings = rows.map((row) => ({
    ...pick(row, ["attendeeId", "listingId", "quantity"]),
    attendeeName: "",
    listingAttendeeId: row.id,
    listingName: "",
    refunded: Boolean(row.refunded),
    window: bookingWindowOf(row, timezone),
  }));
  const forecast = readKitQuantity(() =>
    computeStockForecast({
      ...stock,
      bookings,
      days: dateRange(input.from, input.to),
      today: input.today,
    }),
  );
  if (forecast instanceof KitQuantityOverflow) {
    return { forecast, ready: false as const };
  }
  const ids = visibleAttendees(forecast);
  if (ids.length === 0) return { forecast, ready: false as const };
  const listingIdByBooking = fieldById("listingId")(rows);
  const unassignedListingIds = unique(
    forecast.days.flatMap((day) =>
      day.unassignedBookings.map((booking) =>
        requiredMapValue(listingIdByBooking, booking.listingAttendeeId),
      ),
    ),
  );
  const [contacts, listings] = await readBatchOn(tx, [
    sealedContactsOf(ids),
    from(tables.listings)
      .where({ id: unassignedListingIds })
      .pick("id", "name"),
  ]);
  return {
    contacts,
    forecast,
    listingIdByBooking,
    listingNames: fieldById("name")(listings),
    ready: true as const,
  };
};

export const loadStockForecastData = async (
  input: ForecastRequest,
): Promise<StockForecast | KitQuantityOverflow> => {
  const result = await withReadSnapshot((tx) => forecastOn(tx, input));
  if (!result.ready) return result.forecast;
  const names = await decryptAttendeeNames(
    result.contacts,
    await input.privateKey(),
  );
  return hydrateForecastNames(
    result.forecast,
    names,
    result.listingNames,
    result.listingIdByBooking,
  );
};

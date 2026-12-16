/** Warehouse stock and customer demand for the selected days. */

import { decryptAttendeeNames } from "#db/attendees/queries.ts";
import { sealedContactsOf } from "#db/attendees/reads.ts";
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
import { activeAllocationRowsQuery } from "#db/stock/allocations/guards.ts";
import { withAttendeeName } from "#db/stock/allocations/reads.ts";
import {
  customerStockLineSelect,
  customerStockLinesQuery,
  customerStockLineWithDateSelect,
  STOCK_SUPPLY_COLUMNS,
  sortedStockSupplyItemsQuery,
  stockCatalogLinkReads,
  toStockBooking,
} from "#db/stock/forecast/catalog-reads.ts";
import { fieldById, requiredMapValue, unique, uniqueBy } from "#fp";
import { addDays, dateRange } from "#shared/dates.ts";
import { bookingWindowOf } from "#shared/stock/allocations/rules.ts";
import {
  computeStockForecast,
  type StockForecast,
} from "#shared/stock/forecast/compute.ts";
import { listingCalendarDay } from "#shared/stock/forecast/listing-schedule.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import type { ForecastPlanGroup } from "#shared/stock/plan/result.ts";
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
  ) =>
    customerStockLinesQuery().where(predicate).select(customerStockLineSelect);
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
      customerStockLinesQuery()
        .leftJoin("listing", tables.listings, (line) =>
          and(
            equal(line.listingId, line.listing.id),
            equal(line.startAt, null),
          ),
        )
        .where((line) => among(line.id, params.activeBookingRowIds))
        .select(customerStockLineWithDateSelect),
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

const planGroupBookingIds = (
  planGroups: readonly ForecastPlanGroup[],
): readonly number[] =>
  unique(
    planGroups.flatMap((group) => [
      ...group.bookingIds,
      ...group.notes.flatMap((note) =>
        note.blockingListingAttendeeId === null
          ? []
          : [note.blockingListingAttendeeId],
      ),
    ]),
  );

const visibleAttendees = (
  forecast: StockForecast,
  planBookingIds: readonly number[],
  attendeeIdByBooking: ReadonlyMap<number, number>,
) =>
  unique([
    ...forecast.undatedAlerts.map((alert) => alert.attendeeId),
    ...forecast.days.flatMap((day) => [
      ...day.alerts.map((alert) => alert.attendeeId),
      ...day.unassignedBookings.map((booking) => booking.attendeeId),
    ]),
    ...planBookingIds.map((id) => requiredMapValue(attendeeIdByBooking, id)),
  ]);

/** Display labels for rendering plan groups on the HTML Forecast page. */
export type ForecastPlanMeta = {
  readonly bookingsById: ReadonlyMap<
    number,
    {
      readonly attendeeId: number;
      readonly attendeeName: string;
      readonly listingName: string;
      readonly window: ReturnType<typeof bookingWindowOf>;
    }
  >;
  readonly itemsById: ReadonlyMap<
    number,
    { readonly name: string; readonly sku: string }
  >;
  readonly poolsById: ReadonlyMap<number, string>;
};

export type LoadedStockForecast = {
  readonly forecast: StockForecast;
  readonly meta: ForecastPlanMeta;
};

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

export const readForecastSnapshotOn = async (
  tx: TxScope,
  input: {
    readonly extraBookingIds?: readonly number[] | undefined;
    readonly from: DateString;
    readonly to: DateString;
  },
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
    sortedStockSupplyItemsQuery().pick(...STOCK_SUPPLY_COLUMNS, "revision"),
    ...stockCatalogLinkReads(),
    activeAllocationRowsQuery().pick(
      "id",
      "listingAttendeeId",
      "quantity",
      "revision",
      "status",
      "stockItemId",
    ),
    stockLinkedStandardListings(),
  ]);
  const timezone = settingsRead.timezone;
  const standardIdsIn = (fromDay: DateString, toDay: DateString) =>
    standardListings
      .filter((listing) => {
        const day = listingCalendarDay(listing.date, timezone);
        return day !== undefined && day >= fromDay && day <= toDay;
      })
      .map((listing) => listing.id);
  const stockLinkedListingIds = unique([
    ...poolLinks.map((link) => link.listingId),
    ...itemLinks.map((link) => link.listingId),
  ]);
  const standardDateById = fieldById("date")(standardListings);
  const initialRows = await readForecastBookings(tx, {
    activeBookingRowIds: unique([
      ...allocations.map((alloc) => alloc.listingAttendeeId),
      ...(input.extraBookingIds ?? []),
    ]),
    from: input.from,
    matchingStandardIds: standardIdsIn(input.from, input.to),
    standardDateById,
    stockLinkedListingIds,
    to: input.to,
  });
  // Expand once when multi-day hires cross outside `[from, to]` so competing
  // orders on overlapping dates beyond the displayed range enter the planner.
  const bounds = initialRows.reduce(
    (acc, row) => {
      const window = bookingWindowOf(row, timezone);
      if (window === null) return acc;
      const lastDay = addDays(window.endDay, -1);
      return {
        from: window.startDay < acc.from ? window.startDay : acc.from,
        to: lastDay > acc.to ? lastDay : acc.to,
      };
    },
    { from: input.from, to: input.to },
  );
  const rows =
    bounds.from < input.from || bounds.to > input.to
      ? uniqueBy((row: (typeof initialRows)[number]) => row.id)([
          ...initialRows,
          ...(await readForecastBookings(tx, {
            activeBookingRowIds: [],
            from: bounds.from,
            matchingStandardIds: standardIdsIn(bounds.from, bounds.to),
            standardDateById,
            stockLinkedListingIds,
            to: bounds.to,
          })),
        ])
      : initialRows;
  return { allocations, itemLinks, items, kitLinks, poolLinks, pools, rows };
};

type ForecastRequest = {
  readonly from: DateString;
  readonly privateKey: () => Promise<CryptoKey>;
  readonly to: DateString;
  readonly today: DateString;
};

const forecastOn = async (tx: TxScope, input: ForecastRequest) => {
  const { rows, ...stock } = await readForecastSnapshotOn(tx, input);
  const timezone = settingsRead.timezone;
  const bookings = rows.map((row) => toStockBooking(row, timezone));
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
  const itemsById = new Map(
    stock.items.map((item) => [item.id, { name: item.name, sku: item.sku }]),
  );
  const poolsById = fieldById("name")(stock.pools);
  const attendeeIdByBooking = fieldById("attendeeId")(rows);
  const planBookingIds = planGroupBookingIds(forecast.planGroups);
  const ids = visibleAttendees(forecast, planBookingIds, attendeeIdByBooking);
  if (ids.length === 0) {
    return {
      loaded: {
        forecast,
        meta: { bookingsById: new Map(), itemsById, poolsById },
      },
      ready: "empty" as const,
    };
  }
  const listingIdByBooking = fieldById("listingId")(rows);
  const neededListingIds = unique([
    ...forecast.days.flatMap((day) =>
      day.unassignedBookings.map((booking) =>
        requiredMapValue(listingIdByBooking, booking.listingAttendeeId),
      ),
    ),
    ...planBookingIds.map((id) => requiredMapValue(listingIdByBooking, id)),
  ]);
  const [contacts, listings] = await readBatchOn(tx, [
    sealedContactsOf(ids),
    from(tables.listings).where({ id: neededListingIds }).pick("id", "name"),
  ]);
  const planBookings = bookings.filter((b) =>
    planBookingIds.includes(b.listingAttendeeId),
  );
  return {
    contacts,
    forecast,
    itemsById,
    listingIdByBooking,
    listingNames: fieldById("name")(listings),
    planBookings,
    poolsById,
    ready: true as const,
  };
};

export const loadStockForecastData = async (
  input: ForecastRequest,
): Promise<LoadedStockForecast | KitQuantityOverflow> => {
  const result = await withReadSnapshot((tx) => forecastOn(tx, input));
  if (result.ready === false) return result.forecast;
  if (result.ready === "empty") return result.loaded;
  const names = await decryptAttendeeNames(
    result.contacts,
    await input.privateKey(),
  );
  const forecast = hydrateForecastNames(
    result.forecast,
    names,
    result.listingNames,
    result.listingIdByBooking,
  );
  const bookingsById = new Map(
    result.planBookings.map((b) => [
      b.listingAttendeeId,
      {
        attendeeId: b.attendeeId,
        attendeeName: requiredMapValue(names, b.attendeeId),
        listingName: requiredMapValue(result.listingNames, b.listingId),
        window: b.window,
      },
    ]),
  );
  return {
    forecast,
    meta: {
      bookingsById,
      itemsById: result.itemsById,
      poolsById: result.poolsById,
    },
  };
};

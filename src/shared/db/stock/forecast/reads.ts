/** Warehouse stock and customer demand for the selected days. */

import { decryptAttendeeNames } from "#db/attendees/queries.ts";
import { sealedContactsOf } from "#db/attendees/reads.ts";
import { resultRows, type TxScope, withReadSnapshot } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import {
  among,
  and,
  atLeast,
  atMost,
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
import { activeHoldsQuery } from "#db/stock/hold-reads.ts";
import {
  fieldById,
  iterateUntilAsync,
  requiredMapValue,
  unique,
  uniqueBy,
} from "#fp";
import { addDays, dateRange } from "#shared/dates.ts";
import {
  type BookingWindow,
  windowCoversDay,
} from "#shared/stock/allocations/rules.ts";
import {
  computeStockForecast,
  type StockForecast,
} from "#shared/stock/forecast/compute.ts";
import { listingCalendarDay } from "#shared/stock/forecast/listing-schedule.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import {
  type DiscoveryScope,
  groupDiscovery,
} from "#shared/stock/plan/discovery.ts";
import { allocationsWithWindows } from "#shared/stock/plan/groups.ts";
import type { ForecastPlanGroup } from "#shared/stock/plan/result.ts";
import { datedBookingsOf } from "#shared/stock/plan/verify.ts";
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

/** The interval is half-open. On each extension, exclude all dates from
 *  the previous read, including hires that straddle its boundary. */
const readForecastBookings = async (
  tx: TxScope,
  params: {
    readonly activeBookingRowIds: readonly number[];
    readonly bounds: BookingWindow;
    readonly covered: BookingWindow;
    readonly matchingStandardIds: readonly number[];
    readonly standardDateById: ReadonlyMap<number, string>;
    readonly stockLinkedListingIds: readonly number[];
  },
) => {
  const { activeBookingRowIds, bounds, covered } = params;
  const activeRead = () =>
    customerStockLinesQuery()
      .leftJoin("listing", tables.listings, (line) =>
        and(equal(line.listingId, line.listing.id), equal(line.startAt, null)),
      )
      .where((line) => among(line.id, activeBookingRowIds))
      .select(customerStockLineWithDateSelect);
  if (bounds === null) {
    return resultRows(await tx.execute(activeRead()));
  }
  const midnight = (day: DateString) => `${day}T00:00:00Z`;
  const minStart = midnight(bounds.startDay);
  const maxEndExclusive = midnight(bounds.endDay);
  const outsidePreviousRange = (
    line: Node<"listing_attendees">,
    singleDay: boolean,
  ) => {
    if (covered === null) return true;
    const start = midnight(covered.startDay);
    return or(
      singleDay ? lessThan(line.startAt, start) : atMost(line.endAt, start),
      atLeast(line.startAt, midnight(covered.endDay)),
    );
  };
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
  const [standardRows, singleDayRows, multiDayRows, ...byIdRows] =
    await readBatchOn(tx, [
      forecastLinesWhere((line) => [
        among(line.listingId, params.matchingStandardIds),
        equal(line.startAt, null),
      ]),
      dailyLinesWhere((line) => [
        equal(line.endAt, null),
        atLeast(line.startAt, minStart),
        outsidePreviousRange(line, true),
      ]),
      dailyLinesWhere((line) => [
        greaterThan(line.endAt, minStart),
        outsidePreviousRange(line, false),
      ]),
      ...(activeBookingRowIds.length === 0 ? [] : [activeRead()]),
    ]);
  const withNullDate = <Row extends object>(row: Row) => ({
    ...row,
    listingDate: null as string | null,
  });
  const rows = [
    ...byIdRows.flat(),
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
  planBookings: readonly { readonly attendeeId: number }[],
) =>
  unique([
    ...forecast.undatedAlerts.map((alert) => alert.attendeeId),
    ...forecast.days.flatMap((day) => [
      ...day.alerts.map((alert) => alert.attendeeId),
      ...day.unassignedBookings.map((booking) => booking.attendeeId),
    ]),
    ...planBookings.map((booking) => booking.attendeeId),
  ]);

/** Display labels for rendering plan groups on the HTML Forecast page. */
export type ForecastPlanMeta = {
  readonly bookingsById: ReadonlyMap<
    number,
    {
      readonly attendeeId: number;
      readonly attendeeName: string;
      readonly listingName: string;
      readonly window: BookingWindow;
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
  bookingsById: ReadonlyMap<number, { readonly listingId: number }>,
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
          requiredMapValue(bookingsById, booking.listingAttendeeId).listingId,
        ),
      })),
    })),
    undatedAlerts: forecast.undatedAlerts.map(withName),
  };
};

export const readForecastSnapshotOn = async (
  tx: TxScope,
  input: { readonly today: DateString } & (
    | { readonly extraBookingIds: readonly number[] }
    | { readonly from: DateString; readonly to: DateString }
  ),
) => {
  const [
    items,
    poolLinks,
    itemLinks,
    kitLinks,
    pools,
    activeRows,
    standardListings,
    holds,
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
    activeHoldsQuery(input.today),
  ]);
  const timezone = settingsRead.timezone;
  const display =
    "from" in input
      ? { endDay: addDays(input.to, 1), startDay: input.from }
      : null;
  const targets = "extraBookingIds" in input ? input.extraBookingIds : [];
  const standardDays = standardListings.map(({ date, id }) => ({
    day: listingCalendarDay(date, timezone),
    id,
  }));
  const stockLinkedListingIds = unique([
    ...poolLinks.map((link) => link.listingId),
    ...itemLinks.map((link) => link.listingId),
  ]);
  const standardDateById = fieldById("date")(standardListings);
  const readRows = (
    bounds: BookingWindow,
    covered: BookingWindow,
    activeBookingRowIds: readonly number[],
  ) =>
    readForecastBookings(tx, {
      activeBookingRowIds,
      bounds,
      covered,
      matchingStandardIds: standardDays.flatMap(({ day, id }) =>
        day !== undefined &&
        windowCoversDay(bounds, day) &&
        !windowCoversDay(covered, day)
          ? [id]
          : [],
      ),
      standardDateById,
      stockLinkedListingIds,
    });
  const initialRows = await readRows(
    display,
    null,
    unique([...activeRows.map((row) => row.listingAttendeeId), ...targets]),
  );
  const catalog = { holds, itemLinks, items, kitLinks, poolLinks, pools };
  const toBooking = (row: (typeof initialRows)[number]) =>
    toStockBooking(row, timezone);
  const bookings = initialRows.map(toBooking);
  const bookingsById = new Map(
    bookings.map((booking) => [booking.listingAttendeeId, booking]),
  );
  const allocations = allocationsWithWindows(
    activeRows,
    (id) => requiredMapValue(bookingsById, id).window,
  );
  const { advance, initial } = groupDiscovery(
    {
      allocations,
      catalog,
      today: input.today,
    },
    display,
    targets,
  );
  const start = { batch: datedBookingsOf(bookings), step: initial };
  const scope = await iterateUntilAsync<typeof start, DiscoveryScope>(
    start,
    async ({ batch, step }) => {
      const result = advance(step, batch);
      if (result.done) return result;
      const rows = await readRows(result.next.covered, step.covered, []);
      const added = rows.map(toBooking);
      for (const booking of added) {
        // single-assignment-ignore: the ID read can include later windows
        bookingsById.set(booking.listingAttendeeId, booking);
      }
      return {
        done: false,
        next: {
          batch: datedBookingsOf(added),
          step: result.next,
        },
      };
    },
  );
  return {
    ...catalog,
    ...scope,
    allocations,
    bookings: [...bookingsById.values()],
    bookingsById,
  };
};

type ForecastRequest = {
  readonly from: DateString;
  readonly privateKey: () => Promise<CryptoKey>;
  readonly to: DateString;
  readonly today: DateString;
};

const forecastOn = async (tx: TxScope, input: ForecastRequest) => {
  const stock = await readForecastSnapshotOn(tx, input);
  const forecast =
    stock.discoveryOverflow ??
    readKitQuantity(() =>
      computeStockForecast({
        ...stock,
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
  const planBookings = planGroupBookingIds(forecast.planGroups).map((id) =>
    requiredMapValue(stock.bookingsById, id),
  );
  const ids = visibleAttendees(forecast, planBookings);
  if (ids.length === 0) {
    return {
      loaded: {
        forecast,
        meta: { bookingsById: new Map(), itemsById, poolsById },
      },
      ready: "empty" as const,
    };
  }
  const neededListingIds = unique([
    ...forecast.days.flatMap((day) =>
      day.unassignedBookings.map(
        (booking) =>
          requiredMapValue(stock.bookingsById, booking.listingAttendeeId)
            .listingId,
      ),
    ),
    ...planBookings.map((booking) => booking.listingId),
  ]);
  const [contacts, listings] = await readBatchOn(tx, [
    sealedContactsOf(ids),
    from(tables.listings).where({ id: neededListingIds }).pick("id", "name"),
  ]);
  return {
    bookingsById: stock.bookingsById,
    contacts,
    forecast,
    itemsById,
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
    result.bookingsById,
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

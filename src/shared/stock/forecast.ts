// effects: pure
/** Stock demand per booking and resource, then per day. */

import { pick } from "@std/collections/pick";
import { byId, identity, mapBy, mapNotNullish, once, sumOf } from "#fp";
import { requiredKitItemIds } from "#shared/stock/accessories.ts";
import {
  type AllocationCoreFields,
  type BookingWindow,
  isWindowOverdueOn,
  windowCoversDay,
} from "#shared/stock/allocations.ts";
import {
  bookingRequirementsOf,
  creditBookingAllocations,
  type DemandCatalog,
  type DemandItem,
  type StockResourceKey,
  type StockResourceSummary,
  totalByResource,
} from "#shared/stock/demand.ts";
import {
  isStockItemOutOfService,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import {
  groupItemsByPool,
  poolSupplyCounts,
  type StockPoolRow,
} from "#shared/stock/pools.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export type ForecastAlertKind =
  | "out_of_service_assigned"
  | "overdue_return"
  | "refunded_with_stock";

/** @unread-fields external-output: serialized by wireStockForecast. */
export type ForecastAlert = {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly kind: ForecastAlertKind;
  readonly listingAttendeeId: number;
  readonly sku: string | null;
  readonly stockItemId: number | null;
};

/** @unread-fields external-output: wireStockForecast and propertyColumns. */
export type ForecastResourceRow = StockResourceSummary & {
  readonly needed: number;
  readonly outOfService: number;
  readonly shortage: number;
  readonly sku: string | null;
  readonly spare: number;
  readonly unassigned: number;
  readonly usableSupply: number;
};

export type ForecastUnassignedBooking = {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly listingAttendeeId: number;
  readonly listingName: string;
  readonly unassignedCount: number;
};

export type ForecastDay = {
  readonly alerts: readonly ForecastAlert[];
  readonly date: DateString;
  readonly resources: readonly ForecastResourceRow[];
  readonly unassignedBookings: readonly ForecastUnassignedBooking[];
};

/** @unread-fields dynamic-read: FORECAST_STATS and wireStockForecast. */
export type StockForecast = {
  readonly alertCount: number;
  readonly bookingsNeedingStock: number;
  readonly days: readonly ForecastDay[];
  readonly outOfServiceItems: number;
  readonly shortageDays: number;
  readonly undatedActiveAllocations: number;
};

type ForecastBooking = {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly listingAttendeeId: number;
  readonly listingId: number;
  readonly listingName: string;
  readonly quantity: number;
  readonly refunded: boolean;
  readonly window: BookingWindow;
};

type ForecastInput = DemandCatalog &
  Readonly<{
    allocations: readonly AllocationCoreFields[];
    bookings: readonly ForecastBooking[];
    days: readonly DateString[];
    pools: readonly StockPoolRow[];
    today: DateString;
  }>;

const unassignedTotal = sumOf((row: { unassigned: number }) => row.unassigned);
const allocatedTotal = sumOf((row: { allocated: number }) => row.allocated);

/** Preserve catalogue order, with pools before directly tracked items. */
const supplyOf = ({ itemLinks, items, kitLinks, pools }: ForecastInput) => {
  const members = groupItemsByPool(items);
  const directItemIds = new Set([
    ...itemLinks.map((link) => link.stockItemId),
    ...requiredKitItemIds(kitLinks, (link) => link.accessoryItemId),
  ]);
  const supply = (
    kind: ForecastResourceRow["kind"],
    { id, name }: StockPoolRow,
    sku: string | null,
    stock: readonly DemandItem[],
  ) => {
    const { usableCount, outOfServiceCount } = poolSupplyCounts(stock);
    const key: StockResourceKey = `${kind}:${id}`;
    return {
      key,
      stock: {
        id,
        kind,
        name,
        outOfService: outOfServiceCount,
        sku,
        usableSupply: usableCount,
      },
    };
  };
  return [
    ...pools.map((pool) =>
      supply("pool", pool, null, members.get(pool.id) ?? []),
    ),
    ...items
      .filter((item) => item.poolId === null || directItemIds.has(item.id))
      .map((item) => supply("item", item, item.sku, [item])),
  ];
};

const alertFor = (
  booking: ForecastBooking,
  kind: ForecastAlert["kind"],
  item?: DemandItem,
): ForecastAlert => ({
  ...pick(booking, ["attendeeId", "attendeeName", "listingAttendeeId"]),
  kind,
  sku: item?.sku ?? null,
  stockItemId: item?.id ?? null,
});

const bookingDemand = (
  input: ForecastInput,
  items: ReadonlyMap<number, DemandItem>,
) => {
  const requirements = bookingRequirementsOf(input, items);
  const byBooking = Map.groupBy(
    input.allocations,
    (row) => row.listingAttendeeId,
  );
  return (booking: ForecastBooking) => {
    const allocations = byBooking.get(booking.listingAttendeeId) ?? [];
    const known = mapNotNullish((row: AllocationCoreFields) => {
      const item = items.get(row.stockItemId);
      return item && { item, quantity: row.quantity };
    })(allocations);
    const alerts = [
      ...(booking.refunded && allocations.length > 0
        ? [alertFor(booking, "refunded_with_stock")]
        : []),
      ...known.flatMap(({ item }) =>
        isStockItemUsable(item)
          ? []
          : [alertFor(booking, "out_of_service_assigned", item)],
      ),
    ];
    const expected = requirements(booking);
    const usable = known.flatMap(({ item, quantity }) =>
      isStockItemUsable(item)
        ? [{ itemId: item.id, poolId: item.poolId, quantity }]
        : [],
    );
    const assigned = creditBookingAllocations(expected, usable);
    // Surplus on one order cannot fill a shortfall on another.
    const keys = new Set([...expected.keys(), ...assigned.keys()]);
    const demand = Array.from(keys, (key) => {
      const allocated = assigned.get(key) ?? 0;
      const unassigned = Math.max(0, (expected.get(key) ?? 0) - allocated);
      return { allocated, key, unassigned };
    });
    const unassignedCount = unassignedTotal(demand);
    const unassigned =
      unassignedCount > 0
        ? [
            {
              ...pick(booking, [
                "attendeeId",
                "attendeeName",
                "listingAttendeeId",
                "listingName",
              ]),
              unassignedCount,
            },
          ]
        : [];
    return { alerts, demand, unassigned };
  };
};

const resourceKeysOfItem = (item: DemandItem): readonly StockResourceKey[] =>
  item.poolId === null
    ? [`item:${item.id}`]
    : [`pool:${item.poolId}`, `item:${item.id}`];

const heldSupplyByResource = (
  allocations: readonly AllocationCoreFields[],
  items: ReadonlyMap<number, DemandItem>,
  matches: (row: AllocationCoreFields) => boolean,
): ReadonlyMap<StockResourceKey, number> =>
  totalByResource(
    allocations.flatMap((row) => {
      if (!matches(row)) return [];
      const item = items.get(row.stockItemId);
      if (!item || !isStockItemUsable(item)) return [];
      return resourceKeysOfItem(item).map((key) => ({
        key,
        quantity: row.quantity,
      }));
    }),
  );

export const computeStockForecast = (input: ForecastInput): StockForecast => {
  const items = byId(input.items);
  const supply = supplyOf(input);
  const demandOf = bookingDemand(input, items);
  const bookings = input.bookings.map((booking) => ({
    booking,
    read: once(() => demandOf(booking)),
  }));
  const bookingsById = mapBy(
    "listingAttendeeId",
    identity<ForecastBooking>,
  )(input.bookings);
  const overdueAlerts = input.allocations.flatMap((row) => {
    if (row.status !== "checked_out") return [];
    const booking = bookingsById.get(row.listingAttendeeId);
    if (!booking || !isWindowOverdueOn(booking.window, input.today)) return [];
    return [alertFor(booking, "overdue_return", items.get(row.stockItemId))];
  });
  const overdueAnchorDay: DateString | null = input.days.includes(input.today)
    ? input.today
    : input.days[0] !== undefined && input.days[0] > input.today
      ? input.days[0]
      : null;
  const undatedHeld = heldSupplyByResource(
    input.allocations,
    items,
    (row) => bookingsById.get(row.listingAttendeeId)?.window === null,
  );
  const overdueHeld = heldSupplyByResource(
    input.allocations,
    items,
    (row) =>
      row.status === "checked_out" &&
      isWindowOverdueOn(
        bookingsById.get(row.listingAttendeeId)?.window ?? null,
        input.today,
      ),
  );
  const days = input.days.map((date): ForecastDay => {
    const active = mapNotNullish(
      ({ booking, read }: (typeof bookings)[number]) =>
        windowCoversDay(booking.window, date) ? read() : null,
    )(bookings);
    const byResource = Map.groupBy(
      active.flatMap((row) => row.demand),
      (row) => row.key,
    );
    const resources = mapNotNullish(
      ({ key, stock }: (typeof supply)[number]) => {
        const rows = byResource.get(key);
        if (!rows) return null;
        const allocated = allocatedTotal(rows);
        const unassigned = unassignedTotal(rows);
        const needed = allocated + unassigned;
        const held =
          (undatedHeld.get(key) ?? 0) +
          (date >= input.today ? (overdueHeld.get(key) ?? 0) : 0);
        const usableSupply = Math.max(0, stock.usableSupply - held);
        const balance = usableSupply - needed;
        return {
          ...stock,
          allocated,
          needed,
          shortage: Math.max(0, -balance),
          spare: Math.max(0, balance),
          unassigned,
          usableSupply,
        };
      },
    )(supply);
    const overdue = date === overdueAnchorDay ? overdueAlerts : [];
    return {
      alerts: [...active.flatMap((row) => row.alerts), ...overdue],
      date,
      resources,
      unassignedBookings: active.flatMap((row) => row.unassigned),
    };
  });
  const needing = days.flatMap((day) =>
    day.unassignedBookings.map((row) => row.listingAttendeeId),
  );
  return {
    alertCount: sumOf((day: ForecastDay) => day.alerts.length)(days),
    bookingsNeedingStock: new Set(needing).size,
    days,
    outOfServiceItems: input.items.filter((item) =>
      isStockItemOutOfService(item),
    ).length,
    shortageDays: days.filter((day) =>
      day.resources.some((resource) => resource.shortage > 0),
    ).length,
    undatedActiveAllocations: input.allocations.filter(
      (row) => bookingsById.get(row.listingAttendeeId)?.window === null,
    ).length,
  };
};

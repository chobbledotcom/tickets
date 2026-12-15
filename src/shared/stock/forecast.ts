// effects: pure
/** Stock demand per booking and resource, then per day. */

import { pick } from "@std/collections/pick";
import * as v from "valibot";
import {
  byId,
  identity,
  mapBy,
  mapNotNullish,
  once,
  sumByKey,
  sumOf,
} from "#fp";
import { requiredKitItemIds } from "#shared/stock/accessories.ts";
import {
  type AllocationCoreFields,
  type BookingWindow,
  isWindowOverdueOn,
  windowCoversDay,
} from "#shared/stock/allocations.ts";
import {
  bookingRequirementsOf,
  type CreditedItemAllocation,
  creditableAllocationOf,
  creditBookingAllocationsByItem,
  creditsToResourceMap,
  type DemandCatalog,
  type DemandItem,
  parseResourceKey,
  partitionPhysicalSupply,
  resourceKey,
  type StockResourceSummary,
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

export const ForecastAlertKindSchema = v.picklist([
  "out_of_service_assigned",
  "overdue_return",
  "refunded_with_stock",
]);
export type ForecastAlertKind = v.InferOutput<typeof ForecastAlertKindSchema>;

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
  readonly undatedAlerts: readonly ForecastAlert[];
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
    return {
      key: resourceKey(kind, id),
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
      creditableAllocationOf(item, quantity),
    );
    const creditedByItem = creditBookingAllocationsByItem(expected, usable);
    const assigned = creditsToResourceMap(creditedByItem);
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
    return { alerts, creditedByItem, demand, unassigned };
  };
};

const sumByItemField = <Key extends string>(field: Key) =>
  sumByKey(
    (row: Readonly<{ itemId: number } & Record<Key, number>>) => row.itemId,
    (row) => row[field],
  );

const totalByItem = sumByItemField("quantity");
const totalDirectCredits = sumByItemField("toDirect");
const totalPoolCredits = sumByItemField("toPool");

const heldByItem = (
  allocations: readonly AllocationCoreFields[],
  items: ReadonlyMap<number, DemandItem>,
  matches: (row: AllocationCoreFields) => boolean,
): ReadonlyMap<number, number> =>
  totalByItem(
    allocations.flatMap((row) => {
      if (!matches(row)) return [];
      const item = items.get(row.stockItemId);
      return item ? creditableAllocationOf(item, row.quantity) : [];
    }),
  );

const netItemCapacitiesOn = (
  items: readonly DemandItem[],
  undatedHeld: ReadonlyMap<number, number>,
  overdueHeld: ReadonlyMap<number, number>,
  includeOverdue: boolean,
): ReadonlyMap<number, number> =>
  new Map(
    items.map((item) => {
      const usable = isStockItemUsable(item) ? item.quantity : 0;
      const held =
        (undatedHeld.get(item.id) ?? 0) +
        (includeOverdue ? (overdueHeld.get(item.id) ?? 0) : 0);
      return [item.id, Math.max(0, usable - held)] as const;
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
  const overdueBookingOf = (
    row: AllocationCoreFields,
  ): ForecastBooking | null => {
    if (row.status !== "checked_out") return null;
    const booking = bookingsById.get(row.listingAttendeeId);
    return booking && isWindowOverdueOn(booking.window, input.today)
      ? booking
      : null;
  };
  const isUndatedAllocation = (row: AllocationCoreFields): boolean =>
    bookingsById.get(row.listingAttendeeId)?.window === null;
  const overdueAlerts = input.allocations.flatMap((row) => {
    const booking = overdueBookingOf(row);
    return booking
      ? [alertFor(booking, "overdue_return", items.get(row.stockItemId))]
      : [];
  });
  const overdueAnchorDay: DateString | null = input.days.includes(input.today)
    ? input.today
    : input.days[0] !== undefined && input.days[0] > input.today
      ? input.days[0]
      : null;
  const undatedAlerts = bookings.flatMap(({ booking, read }) =>
    booking.window === null ? read().alerts : [],
  );
  const undatedHeld = heldByItem(input.allocations, items, isUndatedAllocation);
  const overdueHeld = heldByItem(
    input.allocations,
    items,
    (row) => overdueBookingOf(row) !== null,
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
    const dayCredits: readonly CreditedItemAllocation[] = active.flatMap(
      (row) => row.creditedByItem,
    );
    const allocatedDirectByItem = totalDirectCredits(dayCredits);
    const allocatedPoolByItem = totalPoolCredits(dayCredits);
    const unassignedDirectByItem = totalByItem(
      [...byResource.entries()].flatMap(([key, rows]) => {
        const parsed = parseResourceKey(key);
        return parsed.kind === "item"
          ? [{ itemId: parsed.id, quantity: unassignedTotal(rows) }]
          : [];
      }),
    );
    const partitionedSupply = partitionPhysicalSupply({
      allocatedDirectByItem,
      allocatedPoolByItem,
      demandedKeys: new Set(byResource.keys()),
      items: input.items,
      netCapacityByItem: netItemCapacitiesOn(
        input.items,
        undatedHeld,
        overdueHeld,
        date >= input.today,
      ),
      unassignedDirectByItem,
    });
    const resources = mapNotNullish(
      ({ key, stock }: (typeof supply)[number]) => {
        const rows = byResource.get(key);
        if (!rows) return null;
        const allocated = allocatedTotal(rows);
        const unassigned = unassignedTotal(rows);
        const needed = allocated + unassigned;
        const usableSupply = partitionedSupply.get(key) ?? 0;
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
    alertCount:
      sumOf((day: ForecastDay) => day.alerts.length)(days) +
      undatedAlerts.length,
    bookingsNeedingStock: new Set(needing).size,
    days,
    outOfServiceItems: input.items.filter((item) =>
      isStockItemOutOfService(item),
    ).length,
    shortageDays: days.filter((day) =>
      day.resources.some((resource) => resource.shortage > 0),
    ).length,
    undatedActiveAllocations:
      input.allocations.filter(isUndatedAllocation).length,
    undatedAlerts,
  };
};

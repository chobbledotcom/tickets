// effects: pure
/** Future-day stock forecast computation. Evaluates daily bookings and dated
 *  standard listings day by day against usable warehouse supply across both
 *  stock pools and standalone items, with zero double-counting. */

import { byId, requiredMapValue, sumOf } from "#fp";
import { addDays } from "#shared/dates.ts";
import {
  type AllocationCoreFields,
  type BookingWindow,
  isWindowOverdueOn,
  windowCoversDay,
} from "#shared/stock/allocations.ts";
import type {
  StockItemCoreFields,
  StockKitLink,
} from "#shared/stock/calculators.ts";
import { requiredKitAccessories } from "#shared/stock/kit-rollup.ts";
import {
  isStockItemOutOfService,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import { groupItemsByPool, type StockPoolRow } from "#shared/stock/pools.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export type ForecastItem = StockItemCoreFields & {
  readonly poolId: number | null;
};

export type ForecastPoolLink = {
  readonly listingId: number;
  readonly poolId: number;
  readonly quantityRequired: number;
};

export type ForecastItemLink = {
  readonly listingId: number;
  readonly quantityRequired: number;
  readonly stockItemId: number;
};

type ForecastSupplyInput = {
  readonly itemLinks: readonly ForecastItemLink[];
  readonly items: readonly ForecastItem[];
  readonly kitLinks: readonly StockKitLink[];
  readonly poolLinks: readonly ForecastPoolLink[];
  readonly pools: readonly StockPoolRow[];
};

export type ForecastBooking = {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly listingAttendeeId: number;
  readonly listingId: number;
  readonly listingName: string;
  readonly quantity: number;
  readonly refunded: boolean;
  readonly window: BookingWindow;
};

type ForecastDemandInput = {
  readonly allocations: readonly AllocationCoreFields[];
  readonly bookings: readonly ForecastBooking[];
  readonly days: readonly DateString[];
  readonly today: DateString;
};

export type ForecastInput = ForecastSupplyInput & ForecastDemandInput;

/** Resource identity and allocated count for forecast and booking checks. */
export type StockResourceAllocation = {
  readonly allocated: number;
  readonly id: number;
  readonly kind: "item" | "pool";
  readonly name: string;
};

/** @unread-fields external-output: serialized by wireStockForecast. */
export type ForecastResourceRow = StockResourceAllocation & {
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

/** @unread-fields external-output: serialized by wireStockForecast. */
export type ForecastAlert = {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly kind:
    | "out_of_service_assigned"
    | "overdue_return"
    | "refunded_with_stock";
  readonly listingAttendeeId: number;
  readonly sku: string | null;
  readonly stockItemId: number | null;
};

export type ForecastDay = {
  readonly alerts: readonly ForecastAlert[];
  readonly date: DateString;
  readonly resources: readonly ForecastResourceRow[];
  readonly unassignedBookings: readonly ForecastUnassignedBooking[];
};

/** @unread-fields external-output: serialized by wireStockForecast. */
export type StockForecast = {
  readonly alertCount: number;
  readonly bookingsNeedingStock: number;
  readonly days: readonly ForecastDay[];
  readonly outOfServiceItems: number;
  readonly shortageDays: number;
  readonly undatedActiveAllocations: number;
};

type ResourceKey = `item:${number}` | `pool:${number}`;

type SupplyBucket = {
  readonly id: number;
  readonly key: ResourceKey;
  readonly kind: "item" | "pool";
  readonly name: string;
  readonly outOfService: number;
  readonly sku: string | null;
  readonly usableSupply: number;
};

const poolKey = (poolId: number): ResourceKey => `pool:${poolId}`;
const itemKey = (itemId: number): ResourceKey => `item:${itemId}`;

const bucketKeyForItem = (item: ForecastItem): ResourceKey =>
  item.poolId !== null ? poolKey(item.poolId) : itemKey(item.id);

const sumByKey = (
  entries: readonly (readonly [ResourceKey, number])[],
): ReadonlyMap<ResourceKey, number> => {
  const grouped = Map.groupBy(entries, ([key]) => key);
  return new Map(
    [...grouped.entries()].map(([key, pairs]) => [
      key,
      sumOf(([, qty]: readonly [ResourceKey, number]) => qty)(pairs),
    ]),
  );
};

const buildSupplyBuckets = (
  pools: readonly StockPoolRow[],
  items: readonly ForecastItem[],
): readonly SupplyBucket[] => {
  const itemsByPool = groupItemsByPool(items);
  const poolBuckets: readonly SupplyBucket[] = pools.map((pool) => {
    const members = itemsByPool.get(pool.id) ?? [];
    return {
      id: pool.id,
      key: poolKey(pool.id),
      kind: "pool",
      name: pool.name,
      outOfService: sumOf((item: ForecastItem) =>
        isStockItemOutOfService(item) ? item.quantity : 0,
      )(members),
      sku: null,
      usableSupply: sumOf((item: ForecastItem) =>
        isStockItemUsable(item) ? item.quantity : 0,
      )(members),
    };
  });
  const standaloneBuckets: readonly SupplyBucket[] = items
    .filter((item) => item.poolId === null)
    .map((item) => ({
      id: item.id,
      key: itemKey(item.id),
      kind: "item",
      name: item.name,
      outOfService: isStockItemOutOfService(item) ? item.quantity : 0,
      sku: item.sku,
      usableSupply: isStockItemUsable(item) ? item.quantity : 0,
    }));
  return [...poolBuckets, ...standaloneBuckets];
};

const expectedDemandEntriesForBooking = (
  booking: ForecastBooking,
  poolLinksByListing: ReadonlyMap<number, readonly ForecastPoolLink[]>,
  itemLinksByListing: ReadonlyMap<number, readonly ForecastItemLink[]>,
  itemsById: ReadonlyMap<number, ForecastItem>,
  kitLinks: readonly StockKitLink[],
): readonly (readonly [ResourceKey, number])[] => {
  if (booking.refunded) return [];
  const poolEntries = (poolLinksByListing.get(booking.listingId) ?? []).map(
    (link): readonly [ResourceKey, number] => [
      poolKey(link.poolId),
      booking.quantity * link.quantityRequired,
    ],
  );
  const directItemEntries = (
    itemLinksByListing.get(booking.listingId) ?? []
  ).flatMap((link): readonly (readonly [ResourceKey, number])[] => {
    const rootItem = itemsById.get(link.stockItemId);
    if (rootItem === undefined) return [];
    const baseQty = booking.quantity * link.quantityRequired;
    const accessories = requiredKitAccessories(rootItem.id, kitLinks).flatMap(
      ({
        itemId,
        quantityRequired,
      }): readonly (readonly [ResourceKey, number])[] => {
        const accItem = itemsById.get(itemId);
        return accItem === undefined
          ? []
          : [[bucketKeyForItem(accItem), baseQty * quantityRequired]];
      },
    );
    return [[bucketKeyForItem(rootItem), baseQty], ...accessories];
  });
  return [...poolEntries, ...directItemEntries];
};

const overdueAlertFor = (
  booking: ForecastBooking,
  item: ForecastItem | undefined,
): ForecastAlert => ({
  attendeeId: booking.attendeeId,
  attendeeName: booking.attendeeName,
  kind: "overdue_return",
  listingAttendeeId: booking.listingAttendeeId,
  sku: item === undefined ? null : item.sku,
  stockItemId: item === undefined ? null : item.id,
});

/** Compute the day-by-day stock forecast across `[from, to]`. */
export const computeStockForecast = (input: ForecastInput): StockForecast => {
  const itemsById = byId(input.items);
  const bookingsById = new Map(
    input.bookings.map((booking) => [booking.listingAttendeeId, booking]),
  );
  const buckets = buildSupplyBuckets(input.pools, input.items);
  const poolLinksByListing = Map.groupBy(
    input.poolLinks,
    (link) => link.listingId,
  );
  const itemLinksByListing = Map.groupBy(
    input.itemLinks,
    (link) => link.listingId,
  );
  const allocationsByBooking = Map.groupBy(
    input.allocations,
    (allocation) => allocation.listingAttendeeId,
  );
  const allocsOfBooking = (booking: ForecastBooking) =>
    allocationsByBooking.get(booking.listingAttendeeId) ?? [];

  // Precompute per-booking expected and allocated maps once.
  const bookingExpected = new Map(
    input.bookings.map((booking) => [
      booking.listingAttendeeId,
      sumByKey(
        expectedDemandEntriesForBooking(
          booking,
          poolLinksByListing,
          itemLinksByListing,
          itemsById,
          input.kitLinks,
        ),
      ),
    ]),
  );
  const bookingAllocated = new Map(
    input.bookings.map((booking) => {
      const entries = allocsOfBooking(booking).flatMap(
        (allocation): readonly (readonly [ResourceKey, number])[] => {
          const item = itemsById.get(allocation.stockItemId);
          return item === undefined
            ? []
            : [[bucketKeyForItem(item), allocation.quantity]];
        },
      );
      return [booking.listingAttendeeId, sumByKey(entries)] as const;
    }),
  );

  const tomorrow = addDays(input.today, 1);
  const checkedOutAllocations = input.allocations.filter(
    (allocation) => allocation.status === "checked_out",
  );

  const days: readonly ForecastDay[] = input.days.map((day) => {
    const dayBookings = input.bookings.filter((booking) =>
      windowCoversDay(booking.window, day),
    );
    const resources: readonly ForecastResourceRow[] = buckets.flatMap(
      (bucket) => {
        const totals = dayBookings.reduce(
          (acc, booking) => {
            const expected =
              bookingExpected.get(booking.listingAttendeeId)?.get(bucket.key) ??
              0;
            const allocated =
              bookingAllocated
                .get(booking.listingAttendeeId)
                ?.get(bucket.key) ?? 0;
            return {
              allocated: acc.allocated + allocated,
              needed: acc.needed + Math.max(expected, allocated),
              unassigned: acc.unassigned + Math.max(0, expected - allocated),
            };
          },
          { allocated: 0, needed: 0, unassigned: 0 },
        );
        if (totals.needed === 0) return [];
        const shortage = Math.max(0, totals.needed - bucket.usableSupply);
        const spare = Math.max(0, bucket.usableSupply - totals.needed);
        return [
          {
            allocated: totals.allocated,
            id: bucket.id,
            kind: bucket.kind,
            name: bucket.name,
            needed: totals.needed,
            outOfService: bucket.outOfService,
            shortage,
            sku: bucket.sku,
            spare,
            unassigned: totals.unassigned,
            usableSupply: bucket.usableSupply,
          },
        ];
      },
    );

    const unassignedBookings: readonly ForecastUnassignedBooking[] =
      dayBookings.flatMap((booking) => {
        if (booking.refunded) return [];
        const expectedMap = requiredMapValue(
          bookingExpected,
          booking.listingAttendeeId,
        );
        if (expectedMap.size === 0) return [];
        const allocatedMap = requiredMapValue(
          bookingAllocated,
          booking.listingAttendeeId,
        );
        const unassignedCount = sumOf(
          ([key, expected]: readonly [ResourceKey, number]) =>
            Math.max(0, expected - (allocatedMap.get(key) ?? 0)),
        )([...expectedMap.entries()]);
        return unassignedCount > 0
          ? [
              {
                attendeeId: booking.attendeeId,
                attendeeName: booking.attendeeName,
                listingAttendeeId: booking.listingAttendeeId,
                listingName: booking.listingName,
                unassignedCount,
              },
            ]
          : [];
      });

    const dayAlerts: readonly ForecastAlert[] = dayBookings.flatMap(
      (booking) => {
        const allocs = allocsOfBooking(booking);
        if (allocs.length === 0) return [];
        const refundedAlerts: readonly ForecastAlert[] = booking.refunded
          ? [
              {
                attendeeId: booking.attendeeId,
                attendeeName: booking.attendeeName,
                kind: "refunded_with_stock",
                listingAttendeeId: booking.listingAttendeeId,
                sku: null,
                stockItemId: null,
              },
            ]
          : [];
        const outOfServiceAlerts: readonly ForecastAlert[] = allocs.flatMap(
          (allocation): readonly ForecastAlert[] => {
            const item = itemsById.get(allocation.stockItemId);
            if (item === undefined || isStockItemUsable(item)) return [];
            return [
              {
                attendeeId: booking.attendeeId,
                attendeeName: booking.attendeeName,
                kind: "out_of_service_assigned",
                listingAttendeeId: booking.listingAttendeeId,
                sku: item.sku,
                stockItemId: item.id,
              },
            ];
          },
        );
        return [...refundedAlerts, ...outOfServiceAlerts];
      },
    );

    const overdueAlerts: readonly ForecastAlert[] =
      day <= tomorrow
        ? checkedOutAllocations.flatMap(
            (allocation): readonly ForecastAlert[] => {
              const booking = bookingsById.get(allocation.listingAttendeeId);
              if (
                booking === undefined ||
                !isWindowOverdueOn(booking.window, day)
              ) {
                return [];
              }
              return [
                overdueAlertFor(booking, itemsById.get(allocation.stockItemId)),
              ];
            },
          )
        : [];

    return {
      alerts: [...dayAlerts, ...overdueAlerts],
      date: day,
      resources,
      unassignedBookings,
    };
  });

  const needingIds = new Set(
    days.flatMap((day) =>
      day.unassignedBookings.map((booking) => booking.listingAttendeeId),
    ),
  );
  const undatedActiveAllocations = input.allocations.filter((allocation) => {
    const booking = bookingsById.get(allocation.listingAttendeeId);
    return booking !== undefined && booking.window === null;
  }).length;

  return {
    alertCount: sumOf((day: ForecastDay) => day.alerts.length)(days),
    bookingsNeedingStock: needingIds.size,
    days,
    outOfServiceItems: input.items.filter((item) =>
      isStockItemOutOfService(item),
    ).length,
    shortageDays: days.filter((day) =>
      day.resources.some((resource) => resource.shortage > 0),
    ).length,
    undatedActiveAllocations,
  };
};

// effects: pure
/** Stock demand per booking and resource, then per day. */

import { pick } from "@std/collections";
import type * as v from "valibot";
import {
  byId,
  identity,
  mapBy,
  mapNotNullish,
  once,
  requiredMapValue,
  sumByKey,
  sumOf,
} from "#fp";
import type { CamelCasedDeep } from "#shared/column-names.ts";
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
import type { StockForecastResponseSchema } from "#shared/stock/forecast-wire.ts";
import type { StockItemListingRowSchema } from "#shared/stock/item-listings.ts";
import { requiredKitAccessories } from "#shared/stock/kit-rollup.ts";
import {
  isStockItemOutOfService,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import {
  groupItemsByPool,
  poolSupplyCounts,
  type StockPoolListingRowSchema,
  type StockPoolRow,
} from "#shared/stock/pools.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type ForecastResponse = CamelCasedDeep<
  v.InferOutput<typeof StockForecastResponseSchema>
>;
export type ForecastDay = ForecastResponse["days"][number] & {
  readonly date: DateString;
};
export type ForecastResourceRow = ForecastDay["resources"][number];
export type ForecastAlert = ForecastDay["alerts"][number];
export type StockForecast = Omit<ForecastResponse, "from" | "to" | "days"> & {
  readonly days: readonly ForecastDay[];
};

type ForecastItem = StockItemCoreFields & {
  readonly poolId: number | null;
};
type ForecastBooking = Omit<
  ForecastDay["unassignedBookings"][number],
  "unassignedCount"
> & {
  readonly listingId: number;
  readonly quantity: number;
  readonly refunded: boolean;
  readonly window: BookingWindow;
};

type ListingLinks<Schema extends v.GenericSchema> = readonly CamelCasedDeep<
  v.InferOutput<Schema>
>[];

type ForecastInput = {
  readonly allocations: readonly AllocationCoreFields[];
  readonly bookings: readonly ForecastBooking[];
  readonly days: readonly DateString[];
  readonly itemLinks: ListingLinks<typeof StockItemListingRowSchema>;
  readonly items: readonly ForecastItem[];
  readonly kitLinks: readonly StockKitLink[];
  readonly poolLinks: ListingLinks<typeof StockPoolListingRowSchema>;
  readonly pools: readonly StockPoolRow[];
  readonly today: DateString;
};

type ResourceKey = `${ForecastResourceRow["kind"]}:${number}`;
type Amount = { key: ResourceKey; quantity: number };
const unassignedTotal = sumOf((row: { unassigned: number }) => row.unassigned);
const allocatedTotal = sumOf((row: { allocated: number }) => row.allocated);
const totalByResource = sumByKey(
  (row: Amount) => row.key,
  (row) => row.quantity,
);
const itemKey = (item: ForecastItem): ResourceKey =>
  item.poolId === null ? `item:${item.id}` : `pool:${item.poolId}`;

/** Preserve catalogue order, with pools before standalone items. */
const supplyOf = ({ pools, items }: ForecastInput) => {
  const members = groupItemsByPool(items);
  const supply = (
    kind: ForecastResourceRow["kind"],
    { id, name }: StockPoolRow,
    sku: string | null,
    stock: readonly ForecastItem[],
  ) => {
    const { usableCount, outOfServiceCount } = poolSupplyCounts(stock);
    const key: ResourceKey = `${kind}:${id}`;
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
    ...(members.get(null) ?? []).map((item) =>
      supply("item", item, item.sku, [item]),
    ),
  ];
};

const alertFor = (
  booking: ForecastBooking,
  kind: ForecastAlert["kind"],
  item?: ForecastItem,
): ForecastAlert => ({
  ...pick(booking, ["attendeeId", "attendeeName", "listingAttendeeId"]),
  kind,
  sku: item?.sku ?? null,
  stockItemId: item?.id ?? null,
});

/** Listings that share a kit share its expansion. */
const requirementsOf = (
  input: ForecastInput,
  items: ReadonlyMap<number, ForecastItem>,
) => {
  const required = requiredKitAccessories(input.kitLinks);
  const kits = mapBy(
    "stockItemId",
    ({ stockItemId }: ForecastInput["itemLinks"][number]) =>
      once(() => required(stockItemId)),
  )(input.itemLinks);
  const pools = Map.groupBy(input.poolLinks, (link) => link.listingId);
  const direct = Map.groupBy(input.itemLinks, (link) => link.listingId);
  return (booking: ForecastBooking): Amount[] => {
    if (booking.refunded) return [];
    const { listingId, quantity } = booking;
    return [
      ...(pools.get(listingId) ?? []).map(
        (link): Amount => ({
          key: `pool:${link.poolId}`,
          quantity: quantity * link.quantityRequired,
        }),
      ),
      ...(direct.get(listingId) ?? []).flatMap((link) => {
        const root = items.get(link.stockItemId);
        if (!root) return [];
        const count = quantity * link.quantityRequired;
        const accessories = requiredMapValue(kits, root.id)();
        return [
          { key: itemKey(root), quantity: count },
          ...accessories.flatMap(({ itemId, quantityRequired }) => {
            const item = items.get(itemId);
            return item
              ? [{ key: itemKey(item), quantity: count * quantityRequired }]
              : [];
          }),
        ];
      }),
    ];
  };
};

const bookingDemand = (
  input: ForecastInput,
  items: ReadonlyMap<number, ForecastItem>,
) => {
  const requirements = requirementsOf(input, items);
  const byBooking = Map.groupBy(
    input.allocations,
    (row) => row.listingAttendeeId,
  );
  return (booking: ForecastBooking) => {
    const allocations = byBooking.get(booking.listingAttendeeId) ?? [];
    const known = mapNotNullish((row: AllocationCoreFields) => {
      const item = items.get(row.stockItemId);
      return item && { item, key: itemKey(item), quantity: row.quantity };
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
    const assigned = totalByResource(known);
    const expected = totalByResource(requirements(booking));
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
  const tomorrow = addDays(input.today, 1);
  const checkedOut = input.allocations.filter(
    (row) => row.status === "checked_out",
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
        const balance = stock.usableSupply - needed;
        return {
          ...stock,
          allocated,
          needed,
          shortage: Math.max(0, -balance),
          spare: Math.max(0, balance),
          unassigned,
        };
      },
    )(supply);
    const overdue =
      date > tomorrow
        ? []
        : checkedOut.flatMap((row) => {
            const booking = bookingsById.get(row.listingAttendeeId);
            if (!booking || !isWindowOverdueOn(booking.window, date)) return [];
            return [
              alertFor(booking, "overdue_return", items.get(row.stockItemId)),
            ];
          });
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

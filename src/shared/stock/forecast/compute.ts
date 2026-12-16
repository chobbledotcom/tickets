// effects: pure
/** Stock demand per booking and resource, then per day. */

import { pick } from "@std/collections/pick";
import * as v from "valibot";
import {
  byId,
  mapNotNullish,
  once,
  partition,
  requiredMapValue,
  sumByKey,
  sumOf,
} from "#fp";
import {
  extraCustodyCoversDay,
  extraCustodyDays,
} from "#shared/stock/allocations/custody-calendar.ts";
import {
  type AllocationCoreFields,
  type BookingAttendeeIdentity,
  type BookingWindow,
  isWindowOverdueOn,
  windowCoversDay,
} from "#shared/stock/allocations/rules.ts";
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
  type StockResourceKey,
  type StockResourceSummary,
  usableQuantityByItem,
} from "#shared/stock/forecast/demand.ts";
import {
  isStockItemOutOfService,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import {
  allocationsWithWindows,
  provenShortagesByDay,
  type SuggestedBookingDemand,
  suggestedExpectedByBooking,
} from "#shared/stock/plan/groups.ts";
import type { ForecastPlanGroup } from "#shared/stock/plan/result.ts";
import { planForecastGroups } from "#shared/stock/plan/search.ts";
import {
  datedBookingsOf,
  groupByBooking,
  groupByStockItem,
  indexByBookingId,
  manualHoldItemIdsOf,
  type PlanAllocation,
  type PlanItem,
  type RevisionedAllocation,
} from "#shared/stock/plan/verify.ts";
import { groupItemsByPool, type StockPoolRow } from "#shared/stock/pools.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const ForecastAlertKindSchema = v.picklist([
  "out_of_service_assigned",
  "overdue_return",
  "refunded_with_stock",
]);
type ForecastAlertKind = v.InferOutput<typeof ForecastAlertKindSchema>;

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

type ForecastUnassignedBooking = BookingAttendeeIdentity & {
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
  readonly planGroups: readonly ForecastPlanGroup[];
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

type ForecastInput = DemandCatalog<PlanItem> &
  Readonly<{
    bookings: readonly ForecastBooking[];
    days: readonly DateString[];
    nodeBudget?: number | undefined;
    pools: readonly StockPoolRow[];
    today: DateString;
  }> &
  (
    | {
        readonly allocations: readonly RevisionedAllocation[];
        readonly bookingsById?: never;
        readonly incompleteBookingIds?: never;
        readonly planningBookingIds?: never;
      }
    | {
        readonly allocations: readonly PlanAllocation[];
        readonly bookingsById: ReadonlyMap<number, ForecastBooking>;
        readonly incompleteBookingIds: ReadonlySet<number>;
        readonly planningBookingIds: ReadonlySet<number>;
      }
  );

const unassignedTotal = sumOf((row: { unassigned: number }) => row.unassigned);

/** Preserve catalogue order, with pools before directly tracked items. */
const supplyOf = (
  { itemLinks, items, kitLinks, pools }: ForecastInput,
  members: ReadonlyMap<number | null, readonly DemandItem[]>,
) => {
  const directItemIds = new Set([
    ...itemLinks.map((link) => link.stockItemId),
    ...kitLinks
      .filter((link) => link.requiredInKit)
      .map((link) => link.accessoryItemId),
  ]);
  const supply = (
    kind: ForecastResourceRow["kind"],
    { id, name }: StockPoolRow,
    sku: string | null,
    stock: readonly DemandItem[],
  ) => ({
    key: resourceKey(kind, id),
    stock: {
      id,
      kind,
      name,
      outOfService: sumOf((item: DemandItem) =>
        isStockItemOutOfService(item) ? item.quantity : 0,
      )(stock),
      sku,
    },
  });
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
  suggestedExpected: ReadonlyMap<number, SuggestedBookingDemand>,
) => {
  const requirements = bookingRequirementsOf(input, items);
  const byBooking = groupByBooking(input.allocations);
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
    const suggested = suggestedExpected.get(booking.listingAttendeeId);
    const expected =
      suggested?.expected ??
      requirements({ ...booking, committedAllocations: allocations });
    const usable = known.flatMap(({ item, quantity }) =>
      creditableAllocationOf(item, quantity),
    );
    const creditedByItem = creditBookingAllocationsByItem(
      expected,
      usable,
      suggested?.fixedPoolRoots,
    );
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

const netItemCapacitiesOn = (
  items: readonly DemandItem[],
  manualHolds: ReadonlySet<number>,
  undatedHeld: ReadonlyMap<number, number>,
  extraCustodyHeld: ReadonlyMap<number, number>,
): ReadonlyMap<number, number> =>
  new Map(
    items.map((item) => {
      const usable =
        isStockItemUsable(item) && !manualHolds.has(item.id)
          ? item.quantity
          : 0;
      const held =
        (undatedHeld.get(item.id) ?? 0) + (extraCustodyHeld.get(item.id) ?? 0);
      return [item.id, Math.max(0, usable - held)] as const;
    }),
  );

export const computeStockForecast = (input: ForecastInput): StockForecast => {
  const items = byId(input.items);
  const membersByPool = groupItemsByPool(input.items);
  const supply = supplyOf(input, membersByPool);
  const bookingsById = input.bookingsById ?? indexByBookingId(input.bookings);
  const planningIds = input.planningBookingIds;
  const planAllocations =
    input.planningBookingIds === undefined
      ? allocationsWithWindows(
          input.allocations,
          (id) => bookingsById.get(id)?.window ?? null,
        )
      : input.allocations;
  const datedPlanBookings = datedBookingsOf(
    planningIds === undefined
      ? input.bookings
      : input.bookings.filter((booking) =>
          planningIds.has(booking.listingAttendeeId),
        ),
  );
  const planGroups = planForecastGroups({
    allocations: planAllocations,
    bookings: datedPlanBookings,
    catalog: input,
    displayDays: input.days,
    incompleteBookingIds: input.incompleteBookingIds,
    ...(input.nodeBudget === undefined ? {} : { nodeBudget: input.nodeBudget }),
    today: input.today,
  });
  const suggestedExpected = suggestedExpectedByBooking({
    allocations: planAllocations,
    bookings: datedPlanBookings,
    catalog: input,
    planGroups,
  });
  const shortByDay = provenShortagesByDay(planGroups);
  const demandOf = bookingDemand(input, items, suggestedExpected);
  const bookings = input.bookings.map((booking) => ({
    booking,
    read: once(() => demandOf(booking)),
  }));
  const [undatedBookings, datedBookings] = partition(
    ({ booking }: (typeof bookings)[number]) => booking.window === null,
  )(bookings);
  const checkedOutWithBooking = mapNotNullish((row: AllocationCoreFields) => {
    if (row.status !== "checked_out") return null;
    const booking = bookingsById.get(row.listingAttendeeId);
    return booking === undefined ? null : { booking, row };
  })(input.allocations);
  const undatedAllocations = input.allocations.filter(
    (row) => bookingsById.get(row.listingAttendeeId)?.window === null,
  );
  const overdueAlerts = checkedOutWithBooking
    .filter(({ booking }) => isWindowOverdueOn(booking.window, input.today))
    .map(({ booking, row }) =>
      alertFor(booking, "overdue_return", items.get(row.stockItemId)),
    );
  const overdueAnchorDay: DateString | null = input.days.includes(input.today)
    ? input.today
    : input.days[0] !== undefined && input.days[0] > input.today
      ? input.days[0]
      : null;
  const undatedAlerts = undatedBookings.flatMap(({ read }) => read().alerts);
  const undatedHeld = usableQuantityByItem(undatedAllocations, items);
  const extraCustodyEntries = checkedOutWithBooking
    .filter(
      ({ booking }) =>
        extraCustodyDays(booking.window, input.today).kind !== "none",
    )
    .map(({ booking, row }) => ({ row, window: booking.window }));
  const manualHolds = manualHoldItemIdsOf(
    input.items,
    groupByStockItem(planAllocations),
  );
  const baseNetCapacity = once(() =>
    netItemCapacitiesOn(input.items, manualHolds, undatedHeld, new Map()),
  );
  const netCapacityForDay = (date: DateString): ReadonlyMap<number, number> => {
    const activeExtra = extraCustodyEntries.filter(({ window }) =>
      extraCustodyCoversDay(window, input.today, date),
    );
    return activeExtra.length === 0
      ? baseNetCapacity()
      : netItemCapacitiesOn(
          input.items,
          manualHolds,
          undatedHeld,
          usableQuantityByItem(
            activeExtra.map(({ row }) => row),
            items,
          ),
        );
  };
  const days = input.days.map((date): ForecastDay => {
    const active = mapNotNullish(
      ({ booking, read }: (typeof datedBookings)[number]) =>
        windowCoversDay(booking.window, date) ? read() : null,
    )(datedBookings);
    const dayDemand = active.flatMap((row) => row.demand);
    const sumDemand = (field: "allocated" | "unassigned") =>
      sumByKey(
        (row: (typeof dayDemand)[number]) => row.key,
        (row) => row[field],
      )(dayDemand);
    const allocatedByResource = sumDemand("allocated");
    const unassignedByResource = sumDemand("unassigned");
    const dayCredits: readonly CreditedItemAllocation[] = active.flatMap(
      (row) => row.creditedByItem,
    );
    const sumCredits = (field: "toDirect" | "toPool") =>
      sumByKey(
        (row: CreditedItemAllocation) => row.itemId,
        (row) => row[field],
      )(dayCredits);
    const allocatedDirectByItem = sumCredits("toDirect");
    const allocatedPoolByItem = sumCredits("toPool");
    const unassignedDirectByItem = new Map(
      [...unassignedByResource.entries()].flatMap(([key, quantity]) => {
        const parsed = parseResourceKey(key);
        return parsed.kind === "item" ? [[parsed.id, quantity] as const] : [];
      }),
    );
    const dayProvenShort = shortByDay.get(date);
    const demandedKeys = new Set<StockResourceKey>([
      ...allocatedByResource.keys(),
      ...(dayProvenShort?.keys() ?? []),
    ]);
    const relevantItems = [
      ...new Set(
        [...demandedKeys].flatMap((key) => {
          const { id, kind } = parseResourceKey(key);
          return kind === "pool"
            ? (membersByPool.get(id) ?? [])
            : [requiredMapValue(items, id)];
        }),
      ),
    ];
    const partitionedSupply = partitionPhysicalSupply({
      allocatedDirectByItem,
      allocatedPoolByItem,
      demandedKeys,
      items: relevantItems,
      netCapacityByItem: netCapacityForDay(date),
      unassignedDirectByItem,
    });
    const resources = mapNotNullish(
      ({ key, stock }: (typeof supply)[number]) => {
        const allocated = allocatedByResource.get(key);
        const provenMissing = dayProvenShort?.get(key) ?? 0;
        if (allocated === undefined && provenMissing === 0) return null;
        const baseAllocated = allocated ?? 0;
        const baseUnassigned = unassignedByResource.get(key) ?? 0;
        const usableSupply = partitionedSupply.get(key) ?? 0;
        const baseNeeded = baseAllocated + baseUnassigned;
        const baseShortage = Math.max(0, baseNeeded - usableSupply);
        const shortage = Math.max(baseShortage, provenMissing);
        const needed =
          provenMissing > baseShortage
            ? Math.max(baseNeeded, usableSupply + shortage)
            : baseNeeded;
        const unassigned = Math.max(baseUnassigned, needed - baseAllocated);
        return {
          ...stock,
          allocated: baseAllocated,
          needed,
          shortage,
          spare: Math.max(0, usableSupply - needed),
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
    planGroups,
    shortageDays: days.filter((day) =>
      day.resources.some((resource) => resource.shortage > 0),
    ).length,
    undatedActiveAllocations: undatedAllocations.length,
    undatedAlerts,
  };
};

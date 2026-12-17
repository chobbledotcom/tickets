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
  coverBooking,
  type DemandBooking,
  type DemandCatalog,
  type DemandItem,
  indexDemand,
  parseResourceKey,
  partitionPhysicalSupply,
  resourceKey,
  type StockResourceKey,
  type StockResourceSummary,
  usableQuantityByItem,
} from "#shared/stock/forecast/demand.ts";
import {
  netItemCapacitiesOn,
  resourceBalance,
} from "#shared/stock/forecast/supply.ts";
import { type HoldInterval, outsideOrderClaims } from "#shared/stock/holds.ts";
import { isStockItemOutOfService } from "#shared/stock/machines.ts";
import {
  allocationsWithWindows,
  provenShortagesByDay,
  suggestedPicksByBooking,
} from "#shared/stock/plan/groups.ts";
import type {
  ForecastPlanGroup,
  ProposedPick,
} from "#shared/stock/plan/result.ts";
import { planForecastGroups } from "#shared/stock/plan/search.ts";
import {
  datedBookingsOf,
  groupByBooking,
  indexByBookingId,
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
  readonly manualCheck?: true;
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
  /** @unread-fields external-output: wireStockForecast sends unassigned_count. */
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

export type ForecastBooking = DemandBooking &
  BookingAttendeeIdentity & {
    readonly window: BookingWindow;
  };

type ForecastInput = DemandCatalog<PlanItem> &
  Readonly<{
    bookings: readonly ForecastBooking[];
    days: readonly DateString[];
    holds?: readonly HoldInterval[];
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
  suggested: ReadonlyMap<number, readonly ProposedPick[]>,
) => {
  const index = indexDemand(input, items);
  const byBooking = groupByBooking(input.allocations);
  return (booking: ForecastBooking) => {
    const allocations = byBooking.get(booking.listingAttendeeId) ?? [];
    const picks = suggested.get(booking.listingAttendeeId);
    const coverage = coverBooking(
      index,
      booking,
      allocations,
      picks ? { kind: "proposed", picks } : { kind: "committed" },
    );
    const alerts = [
      ...(booking.refunded && allocations.length > 0
        ? [alertFor(booking, "refunded_with_stock")]
        : []),
      ...coverage.unusableClaims.map(({ stockItemId }) =>
        alertFor(
          booking,
          "out_of_service_assigned",
          requiredMapValue(items, stockItemId),
        ),
      ),
    ];
    const demand = Array.from(coverage.requirements, ([key, required]) => {
      const allocated = coverage.allocated.get(key) ?? 0;
      return { allocated, key, unassigned: required - allocated };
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
    return {
      alerts,
      credits: coverage.credits.filter((row) => row.source === "committed"),
      demand,
      unassigned,
      uncreditedByItem: coverage.uncreditedByItem,
    };
  };
};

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
  const suggested = suggestedPicksByBooking(planGroups);
  const shortByDay = provenShortagesByDay(planGroups);
  const uncertain = new Set(
    planGroups.flatMap(({ result, bookingIds }) =>
      result.kind === "not_verified" || result.kind === "incompatible"
        ? bookingIds
        : [],
    ),
  );
  const demandOf = bookingDemand(input, items, suggested);
  const bookings = input.bookings.map((booking) => ({
    booking,
    read: once(() => ({
      ...demandOf(booking),
      uncertain: uncertain.has(booking.listingAttendeeId),
    })),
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
  const outside = outsideOrderClaims(input.items, planAllocations, input.holds);
  const baseNetCapacity = once(() =>
    netItemCapacitiesOn(input.items, undatedHeld, new Map()),
  );
  const netCapacityForDay = (date: DateString): ReadonlyMap<number, number> => {
    const activeExtra = extraCustodyEntries.filter(({ window }) =>
      extraCustodyCoversDay(window, input.today, date),
    );
    const other = outside.filter(
      ({ window }) => window === null || windowCoversDay(window, date),
    );
    return activeExtra.length === 0 && other.length === 0
      ? baseNetCapacity()
      : netItemCapacitiesOn(
          input.items,
          undatedHeld,
          usableQuantityByItem(
            [...other, ...activeExtra.map(({ row }) => row)],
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
    const manualKeys = new Set(
      active.flatMap((row) =>
        row.uncertain
          ? row.demand.flatMap(({ key, unassigned }) =>
              unassigned > 0 ? [key] : [],
            )
          : [],
      ),
    );
    const sumDemand = (field: "allocated" | "unassigned") =>
      sumByKey(
        (row: (typeof dayDemand)[number]) => row.key,
        (row) => row[field],
      )(dayDemand);
    const allocatedByResource = sumDemand("allocated");
    const unassignedByResource = sumDemand("unassigned");
    const dayCredits = active.flatMap((row) => row.credits);
    const [direct, pooled] = partition((row: (typeof dayCredits)[number]) =>
      row.key.startsWith("item:"),
    )(dayCredits);
    const sumCredits = sumByKey(
      (row: (typeof dayCredits)[number]) => row.itemId,
      (row) => row.quantity,
    );
    const uncreditedByItem = sumByKey(
      ([id]: [number, number]) => id,
      ([, quantity]) => quantity,
    )(active.flatMap((row) => [...row.uncreditedByItem]));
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
      allocatedDirectByItem: sumCredits(direct),
      allocatedPoolByItem: sumCredits(pooled),
      demandedKeys,
      items: relevantItems,
      netCapacityByItem: netCapacityForDay(date),
      unassignedDirectByItem,
      uncreditedByItem,
    });
    const resources = mapNotNullish(
      ({ key, stock }: (typeof supply)[number]) => {
        const allocated = allocatedByResource.get(key);
        const provenMissing = dayProvenShort?.get(key) ?? 0;
        if (allocated === undefined && provenMissing === 0) return null;
        return {
          ...stock,
          ...resourceBalance(
            allocated ?? 0,
            unassignedByResource.get(key) ?? 0,
            partitionedSupply.get(key) ?? 0,
            provenMissing,
            manualKeys.has(key),
          ),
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

// effects: pure
/** Booking requirement analysis and connected-component grouping for the
 *  cross-order stock feasibility planner. */

import { byId, requiredMapValue, sumByKey } from "#fp";
import { strongComponents } from "#shared/graph.ts";
import {
  type BookingWindow,
  windowsOverlap,
} from "#shared/stock/allocations/rules.ts";
import {
  lazyKitLookup,
  resourceKey,
  type StockResourceKey,
  subtractItemCounts,
} from "#shared/stock/forecast/demand.ts";
import {
  type AnalyzedBooking,
  type PlannerContext,
  usablePoolMembers,
} from "#shared/stock/plan/explain.ts";
import type {
  ForecastPlanGroup,
  StockPlanResult,
} from "#shared/stock/plan/result.ts";
import {
  activeBookingsOf,
  creditAndExpandBooking,
  explicitResourceMap,
  groupByBooking,
  groupByStockItem,
  indexByBookingId,
  manualHoldItemIdsOf,
  type PlanAllocation,
  type PlanBooking,
  type PlanSnapshotInput,
  type RevisionedAllocation,
} from "#shared/stock/plan/verify.ts";
import { groupItemsByPool } from "#shared/stock/pools.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const allocationsWithWindows = (
  allocations: readonly RevisionedAllocation[],
  windowOf: (bookingId: number) => BookingWindow,
): readonly PlanAllocation[] =>
  allocations.map((row) => ({
    ...row,
    window: windowOf(row.listingAttendeeId),
  }));

/** Build the indexed planner context shared by forecast search and approval. */
export const createPlannerContext = (
  input: Pick<PlanSnapshotInput, "allocations" | "catalog" | "today">,
  nodeBudget: number,
): PlannerContext => {
  const activeByItem = groupByStockItem(input.allocations);
  return {
    activeByItem,
    allocations: input.allocations,
    catalog: input.catalog,
    itemsById: byId(input.catalog.items),
    manualHolds: manualHoldItemIdsOf(input.catalog.items, activeByItem),
    membersByPool: groupItemsByPool(input.catalog.items),
    nodeBudget,
    requiredFor: lazyKitLookup(input.catalog),
    today: input.today,
  };
};

/** Compute outstanding direct/pool needs and resource touch tokens for one
 *  dated customer booking line against its fixed usable allocations. */
export const analyzeBooking = (
  ctx: PlannerContext,
  booking: PlanBooking,
  fixedRows: readonly PlanAllocation[],
): AnalyzedBooking => {
  const {
    direct,
    directCredited,
    exact: baseReq,
    fixedByItem,
    fixedPoolRoots,
    poolCredited,
    pools,
  } = creditAndExpandBooking({
    booking,
    catalog: ctx.catalog,
    fixedRows,
    itemsById: ctx.itemsById,
    requiredFor: ctx.requiredFor,
  });
  const remDirect = subtractItemCounts(direct, directCredited);
  const remPools = subtractItemCounts(pools, poolCredited);
  const baseRem = subtractItemCounts(baseReq, fixedByItem);
  const rootItemIds = [
    ...baseReq.keys(),
    ...[...remPools.keys()].flatMap((poolId) =>
      usablePoolMembers(ctx, poolId).map((item) => item.id),
    ),
  ];
  const kitItemIds = rootItemIds.flatMap((id) =>
    ctx.requiredFor(id).map((acc) => acc.itemId),
  );
  const touchTokens = new Set([
    ...[...rootItemIds, ...kitItemIds].map((id) => `item:${id}`),
    ...[...remPools.keys()].map((poolId) => `pool:${poolId}`),
  ]);
  return {
    baseRem,
    booking,
    directNeeds: direct,
    fixedByItem,
    fixedPoolRoots,
    hasOutstanding: remDirect.size > 0 || remPools.size > 0 || baseRem.size > 0,
    remDirect,
    remPools,
    touchTokens,
  };
};

/** Search and approval must use the same outstanding orders. */
export const outstandingGroups = (
  ctx: PlannerContext,
  bookings: readonly PlanBooking[],
) => {
  const fixedByBooking = groupByBooking(ctx.allocations);
  const outstanding = activeBookingsOf(bookings)
    .map((booking) =>
      analyzeBooking(
        ctx,
        booking,
        fixedByBooking.get(booking.listingAttendeeId) ?? [],
      ),
    )
    .filter((row) => row.hasOutstanding);
  return connectedComponentsOf(outstanding);
};

/** Partition outstanding bookings into independent connected components whose
 *  windows overlap and share at least one direct item, pool, pool member, or
 *  required kit accessory. */
export const connectedComponentsOf = (
  outstanding: readonly AnalyzedBooking[],
): readonly (readonly AnalyzedBooking[])[] => {
  const sorted = outstanding.toSorted(
    (a, b) => a.booking.listingAttendeeId - b.booking.listingAttendeeId,
  );
  const edges = new Map(sorted.map((row) => [row, new Set<AnalyzedBooking>()]));
  // For each resource, the booking with the latest end connects every
  // overlap in start order. A full pairwise scan adds no new members.
  const latest = new Map<string, AnalyzedBooking>();
  const byStart = outstanding.toSorted((a, b) =>
    a.booking.window.startDay.localeCompare(b.booking.window.startDay),
  );
  for (const row of byStart) {
    for (const token of row.touchTokens) {
      const prior = latest.get(token);
      if (prior && windowsOverlap(prior.booking.window, row.booking.window)) {
        // single-assignment-ignore: build both directions once per neighbour
        requiredMapValue(edges, row).add(prior);
        // single-assignment-ignore: build both directions once per neighbour
        requiredMapValue(edges, prior).add(row);
        if (prior.booking.window.endDay >= row.booking.window.endDay) continue;
      }
      // single-assignment-ignore: retain one live interval per resource
      latest.set(token, row);
    }
  }
  const neighbours = (row: AnalyzedBooking) => [
    ...requiredMapValue(edges, row),
  ];
  const components = strongComponents(sorted, neighbours, neighbours);
  return [
    ...Map.groupBy(sorted, (row) => requiredMapValue(components, row)).values(),
  ];
};

export type SuggestedBookingDemand = {
  readonly expected: ReadonlyMap<StockResourceKey, number>;
  readonly fixedPoolRoots: ReadonlyMap<number, number>;
};

/** Compute exact resource requirements and fixed pool-root credits for every
 *  booking covered by a `suggested` plan group. */
export const suggestedExpectedByBooking = (
  input: Omit<PlanSnapshotInput, "today"> & {
    readonly planGroups: readonly ForecastPlanGroup[];
  },
): ReadonlyMap<number, SuggestedBookingDemand> => {
  const suggestedPicks = input.planGroups.flatMap((group) =>
    group.result.kind === "suggested" ? group.result.picks : [],
  );
  if (suggestedPicks.length === 0) return new Map();
  const itemsById = byId(input.catalog.items);
  const requiredFor = lazyKitLookup(input.catalog);
  const bookingsById = indexByBookingId(input.bookings);
  const allocsByBooking = groupByBooking(input.allocations);
  const picksByBooking = groupByBooking(suggestedPicks);
  return new Map(
    [...picksByBooking.entries()].map(([bookingId, picks]) => {
      const booking = requiredMapValue(bookingsById, bookingId);
      const { exact, fixedPoolRoots, poolMemberRoots, pools } =
        creditAndExpandBooking({
          booking,
          catalog: input.catalog,
          fixedRows: allocsByBooking.get(bookingId) ?? [],
          itemsById,
          pickByItem: new Map(
            picks.map((p) => [p.stockItemId, p.quantity] as const),
          ),
          requiredFor,
        });
      return [
        bookingId,
        {
          expected: explicitResourceMap(
            subtractItemCounts(exact, poolMemberRoots),
            pools,
          ),
          fixedPoolRoots,
        },
      ] as const;
    }),
  );
};

type ShortPlanResult = Extract<StockPlanResult, { readonly kind: "short" }>;

const sumShortResults = sumByKey(
  (result: ShortPlanResult) =>
    resourceKey(result.resourceKind, result.resourceId),
  (result) => result.missing,
);

/** Group proven `short` deficits by `(day -> (resourceKey -> missing))`. */
export const provenShortagesByDay = (
  planGroups: readonly ForecastPlanGroup[],
): ReadonlyMap<DateString, ReadonlyMap<StockResourceKey, number>> => {
  const shortResults = planGroups.flatMap((group) =>
    group.result.kind === "short" ? [group.result] : [],
  );
  const grouped = Map.groupBy(shortResults, (result) => result.day);
  return new Map(
    [...grouped.entries()].map(
      ([day, list]) => [day, sumShortResults(list)] as const,
    ),
  );
};

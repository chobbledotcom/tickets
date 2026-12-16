// effects: pure
/** Booking requirement analysis and connected-component grouping for the
 *  cross-order stock feasibility planner. */

import { byId, requiredMapValue, sumByKey } from "#fp";
import { strongComponents } from "#shared/graph.ts";
import { firstOf } from "#shared/required-value.ts";
import { windowsOverlap } from "#shared/stock/allocations/rules.ts";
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
  creditAndExpandBooking,
  explicitResourceMap,
  groupByBooking,
  groupByStockItem,
  indexByBookingId,
  manualHoldItemIdsOf,
  type PlanAllocation,
  type PlanBooking,
  type PlanSnapshotInput,
} from "#shared/stock/plan/verify.ts";
import { groupItemsByPool } from "#shared/stock/pools.ts";
import type { DateString } from "#shared/validation/date-string.ts";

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
    poolCredited,
    poolMemberRoots: fixedPoolRoots,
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

/** Analyze every dated booking against `ctx.allocations`. */
export const analyzeBookingsInContext = (
  ctx: PlannerContext,
  bookings: readonly PlanBooking[],
): readonly AnalyzedBooking[] => {
  const fixedByBooking = groupByBooking(ctx.allocations);
  return bookings.map((booking) =>
    analyzeBooking(
      ctx,
      booking,
      fixedByBooking.get(booking.listingAttendeeId) ?? [],
    ),
  );
};

/** Partition outstanding bookings into independent connected components whose
 *  windows overlap and share at least one direct item, pool, pool member, or
 *  required kit accessory. */
export const connectedComponentsOf = (
  outstanding: readonly AnalyzedBooking[],
): readonly (readonly AnalyzedBooking[])[] => {
  if (outstanding.length === 0) return [];
  const byBookingId = new Map(
    outstanding.map((row) => [row.booking.listingAttendeeId, row] as const),
  );
  const ids = [...byBookingId.keys()].toSorted((a, b) => a - b);
  const neighbors = (id: number): readonly number[] => {
    const row = requiredMapValue(byBookingId, id);
    return ids.filter((otherId) => {
      if (otherId === id) return false;
      const other = requiredMapValue(byBookingId, otherId);
      if (!windowsOverlap(row.booking.window, other.booking.window)) {
        return false;
      }
      return [...row.touchTokens].some((token) => other.touchTokens.has(token));
    });
  };
  const compIds = strongComponents(ids, neighbors, neighbors);
  const grouped = Map.groupBy(ids, (id) => requiredMapValue(compIds, id));
  return [...grouped.values()]
    .map((groupIds) =>
      groupIds
        .toSorted((a, b) => a - b)
        .map((id) => requiredMapValue(byBookingId, id)),
    )
    .toSorted(
      (a, b) =>
        firstOf(a, "Empty component")[0].booking.listingAttendeeId -
        firstOf(b, "Empty component")[0].booking.listingAttendeeId,
    );
};

/** Compute exact resource requirements (keeping pool keys unapproved while
 *  expanding exact kit accessories of chosen pool members) for every booking
 *  covered by a `suggested` plan group. */
export const suggestedExpectedByBooking = (
  input: Omit<PlanSnapshotInput, "today"> & {
    readonly planGroups: readonly ForecastPlanGroup[];
  },
): ReadonlyMap<number, ReadonlyMap<StockResourceKey, number>> => {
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
      const { exact, poolMemberRoots, pools } = creditAndExpandBooking({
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
        explicitResourceMap(subtractItemCounts(exact, poolMemberRoots), pools),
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

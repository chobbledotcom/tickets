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
  coverBooking,
  indexDemand,
  lazyKitLookup,
  resourceKey,
  type StockResourceKey,
  subtractItemCounts,
} from "#shared/stock/forecast/demand.ts";
import { claimsByItem } from "#shared/stock/holds.ts";
import {
  type AnalyzedBooking,
  type PlannerContext,
  usablePoolMembers,
} from "#shared/stock/plan/explain.ts";
import type {
  ForecastPlanGroup,
  ProposedPick,
  StockPlanResult,
} from "#shared/stock/plan/result.ts";
import {
  activeBookingsOf,
  groupByBooking,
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
  const { items, holds } = input.catalog;
  const itemsById = byId(items);
  const requiredFor = lazyKitLookup(input.catalog);
  return {
    activeByItem: claimsByItem(items, input.allocations, holds),
    allocations: input.allocations,
    catalog: input.catalog,
    demand: indexDemand(input.catalog, itemsById, requiredFor),
    itemsById,
    membersByPool: groupItemsByPool(input.catalog.items),
    nodeBudget,
    requiredFor,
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
    exact: baseReq,
    fixedByItem,
    fixedPoolRoots,
    remDirect,
    unresolvedPools: remPools,
  } = coverBooking(ctx.demand, booking, fixedRows, { kind: "committed" });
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

/** Only a proposal selects actual kits for the open slots. */
export const suggestedPicksByBooking = (
  planGroups: readonly ForecastPlanGroup[],
): ReadonlyMap<number, readonly ProposedPick[]> => {
  const suggestedPicks = planGroups.flatMap((group) =>
    group.result.kind === "suggested" ? group.result.picks : [],
  );
  return groupByBooking(suggestedPicks);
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

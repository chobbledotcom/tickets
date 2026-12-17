// effects: pure
/** Proven shortage detection and constraint-note explanations for the
 *  cross-order stock planner. */

import { requiredMapValue, sumOf } from "#fp";
import { firstOf } from "#shared/required-value.ts";
import {
  extraCustodyCoversDay,
  peakOverlappingQuantity,
} from "#shared/stock/allocations/custody-calendar.ts";
import {
  type ActiveAllocationInterval,
  windowCoversDay,
  windowsOverlap,
} from "#shared/stock/allocations/rules.ts";
import type {
  DemandIndex,
  DemandItem,
  FixedCoverage,
} from "#shared/stock/forecast/demand.ts";
import type { ItemClaim } from "#shared/stock/holds.ts";
import type { RequiredAccessory } from "#shared/stock/kit-rollup.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import type {
  PlanConstraintNote,
  ProposedPick,
  StockPlanResult,
} from "#shared/stock/plan/result.ts";
import {
  groupByBooking,
  groupByStockItem,
  indexByBookingId,
  type PlanAllocation,
  type PlanBooking,
  type PlanCatalog,
  sortById,
} from "#shared/stock/plan/verify.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export type AnalyzedBooking = FixedCoverage & {
  readonly baseRem: ReadonlyMap<number, number>;
  readonly booking: PlanBooking;
  readonly directNeeds: ReadonlyMap<number, number>;
  readonly hasOutstanding: boolean;
  readonly remDirect: ReadonlyMap<number, number>;
  readonly remPools: ReadonlyMap<number, number>;
  readonly touchTokens: ReadonlySet<string>;
};

export type PlannerContext = {
  readonly activeByItem: ReadonlyMap<number, readonly ItemClaim[]>;
  readonly allocations: readonly PlanAllocation[];
  readonly catalog: PlanCatalog;
  readonly itemsById: ReadonlyMap<number, DemandItem>;
  readonly demand: DemandIndex;
  readonly membersByPool: ReadonlyMap<number | null, readonly DemandItem[]>;
  readonly nodeBudget: number;
  readonly requiredFor: (itemId: number) => readonly RequiredAccessory[];
  readonly today: DateString;
};

/** Nested `(day -> (itemId -> excess))` map for proven leaf deficits. */
export type DayExcessByItem = ReadonlyMap<
  DateString,
  ReadonlyMap<number, number>
>;

export const usablePoolMembers = (ctx: PlannerContext, poolId: number) =>
  sortById((ctx.membersByPool.get(poolId) ?? []).filter(isStockItemUsable));

export const freeQuantityOnWindow = (
  item: Pick<DemandItem, "quantity">,
  existing: readonly ActiveAllocationInterval[],
  tentative: readonly ActiveAllocationInterval[],
  window: ActiveAllocationInterval["window"],
  today: DateString,
): number =>
  Math.max(
    0,
    item.quantity -
      peakOverlappingQuantity(
        tentative.length ? [...existing, ...tentative] : existing,
        window,
        today,
      ).peak,
  );

export const activeUsageOnDay = (
  rows: readonly ActiveAllocationInterval[],
  day: DateString,
  today: DateString,
): number =>
  sumOf((row: ActiveAllocationInterval) => {
    if (row.window === null || windowCoversDay(row.window, day)) {
      return row.quantity;
    }
    return row.status === "checked_out" &&
      extraCustodyCoversDay(row.window, today, day)
      ? row.quantity
      : 0;
  })(rows);

const indexGroupBookings = (
  group: readonly AnalyzedBooking[],
): ReadonlyMap<number, PlanBooking> =>
  indexByBookingId(group.map((row) => row.booking));

const usableCapacityOf = (item: DemandItem | undefined): number =>
  item !== undefined && isStockItemUsable(item) ? item.quantity : 0;

/** Inputs shared by leaf overflow inspection and constraint-note explanation. */
export type GroupPicksInput = {
  readonly ctx: PlannerContext;
  readonly group: readonly AnalyzedBooking[];
  readonly picks: readonly ProposedPick[];
};

const freeCapacityOnDay = (
  ctx: PlannerContext,
  itemId: number,
  day: DateString,
): number =>
  Math.max(
    0,
    usableCapacityOf(ctx.itemsById.get(itemId)) -
      activeUsageOnDay(ctx.activeByItem.get(itemId) ?? [], day, ctx.today),
  );

/** Compute all `(day, itemId) -> excess` overflows for one root-complete leaf. */
export const leafOverflows = (
  { ctx, group, picks }: GroupPicksInput,
  days: readonly DateString[],
): DayExcessByItem => {
  const bookingsById = indexGroupBookings(group);
  const picksByItem = groupByStockItem(picks);
  const dayEntries = days.flatMap((day) => {
    const itemEntries = [...picksByItem.entries()].flatMap(
      ([itemId, itemPicks]) => {
        const proposed = sumOf((pick: ProposedPick) =>
          windowCoversDay(
            requiredMapValue(bookingsById, pick.listingAttendeeId).window,
            day,
          )
            ? pick.quantity
            : 0,
        )(itemPicks);
        if (proposed === 0) return [];
        const free = freeCapacityOnDay(ctx, itemId, day);
        return proposed > free ? [[itemId, proposed - free] as const] : [];
      },
    );
    return itemEntries.length > 0 ? [[day, new Map(itemEntries)] as const] : [];
  });
  return new Map(dayEntries);
};

/** Intersect leaf deficits across all root-valid branches. Keep the minimum
 *  excess so only deficits shared by every root combination survive. */
export const intersectDeficits = (
  prior: DayExcessByItem | null,
  next: DayExcessByItem,
): DayExcessByItem => {
  if (prior === null) return next;
  return new Map(
    [...prior.entries()].flatMap(([day, byItem]) => {
      const nextByItem = next.get(day);
      if (nextByItem === undefined) return [];
      const kept = [...byItem.entries()].flatMap(([itemId, qty]) => {
        const other = nextByItem.get(itemId);
        return other === undefined
          ? []
          : [[itemId, Math.min(qty, other)] as const];
      });
      return kept.length > 0 ? [[day, new Map(kept)] as const] : [];
    }),
  );
};

const sortedKeysFrom = (
  group: readonly AnalyzedBooking[],
  readMap: (row: AnalyzedBooking) => ReadonlyMap<number, number>,
): readonly number[] =>
  [...new Set(group.flatMap((row) => [...readMap(row).keys()]))].toSorted(
    (a, b) => a - b,
  );

const firstResourceDeficitOnDay = (spec: {
  readonly activeOnDay: readonly AnalyzedBooking[];
  readonly day: DateString;
  readonly freeOf: (id: number) => number;
  readonly ids: readonly number[];
  readonly needOf: (row: AnalyzedBooking, id: number) => number;
  readonly resourceKind: "item" | "pool";
}): Extract<StockPlanResult, { readonly kind: "short" }> | null => {
  for (const id of spec.ids) {
    const needed = sumOf((row: AnalyzedBooking) => spec.needOf(row, id))(
      spec.activeOnDay,
    );
    if (needed === 0) continue;
    const free = spec.freeOf(id);
    if (needed > free) {
      return {
        day: spec.day,
        kind: "short",
        missing: needed - free,
        resourceId: id,
        resourceKind: spec.resourceKind,
      };
    }
  }
  return null;
};

/** Earliest proven direct-item or pool deficit across the component's days. */
export const provenRootDeficit = (
  ctx: PlannerContext,
  group: readonly AnalyzedBooking[],
  days: readonly DateString[],
): Extract<StockPlanResult, { readonly kind: "short" }> | null => {
  const directIds = sortedKeysFrom(group, (row) => row.remDirect);
  const poolIds = sortedKeysFrom(group, (row) => row.remPools);
  for (const day of days) {
    const activeOnDay = group.filter((row) =>
      windowCoversDay(row.booking.window, day),
    );
    const hit =
      firstResourceDeficitOnDay({
        activeOnDay,
        day,
        freeOf: (itemId) => freeCapacityOnDay(ctx, itemId, day),
        ids: directIds,
        needOf: (row, id) => row.remDirect.get(id) ?? 0,
        resourceKind: "item",
      }) ??
      firstResourceDeficitOnDay({
        activeOnDay,
        day,
        freeOf: (poolId) =>
          sumOf((member: DemandItem) => {
            const directClaim = sumOf(
              (row: AnalyzedBooking) => row.baseRem.get(member.id) ?? 0,
            )(activeOnDay);
            const existingUsed = activeUsageOnDay(
              ctx.activeByItem.get(member.id) ?? [],
              day,
              ctx.today,
            );
            return Math.max(0, member.quantity - existingUsed - directClaim);
          })(usablePoolMembers(ctx, poolId)),
        ids: poolIds,
        needOf: (row, id) => row.remPools.get(id) ?? 0,
        resourceKind: "pool",
      });
    if (hit !== null) return hit;
  }
  return null;
};

/** Earliest proven accessory/item deficit shared across every root-valid leaf. */
export const provenLeafDeficit = (
  evaluatedLeaves: number,
  leafDeficits: DayExcessByItem | null,
): Extract<StockPlanResult, { readonly kind: "short" }> | null => {
  if (
    evaluatedLeaves === 0 ||
    leafDeficits === null ||
    leafDeficits.size === 0
  ) {
    return null;
  }
  const [day] = firstOf(
    [...leafDeficits.keys()].toSorted(),
    "Empty leaf deficit days",
  );
  const byItem = requiredMapValue(leafDeficits, day);
  const [firstId] = firstOf(
    [...byItem.keys()].toSorted((a, b) => a - b),
    "Empty leaf deficit items",
  );
  return {
    day,
    kind: "short",
    missing: requiredMapValue(byItem, firstId),
    resourceId: firstId,
    resourceKind: "item",
  };
};

const noteFor = (
  booking: PlanBooking,
  member: DemandItem,
  reason: PlanConstraintNote["reason"],
  blockingListingAttendeeId: number | null = null,
  blockingSku: string | null = null,
): PlanConstraintNote => ({
  blockingListingAttendeeId,
  blockingSku,
  listingAttendeeId: booking.listingAttendeeId,
  reason,
  sku: member.sku,
  stockItemId: member.id,
});

const explainAlternative = (
  ctx: PlannerContext,
  booking: PlanBooking,
  member: DemandItem,
  groupBookingsById: ReadonlyMap<number, PlanBooking>,
  picks: readonly ProposedPick[],
): PlanConstraintNote | null => {
  if (!isStockItemUsable(member)) {
    return noteFor(booking, member, "out_of_service");
  }
  const claims = ctx.activeByItem.get(member.id) ?? [];
  if (
    claims.some(
      (row) => row.manual && windowsOverlap(booking.window, row.window),
    ) &&
    freeQuantityOnWindow(member, claims, [], booking.window, ctx.today) === 0
  ) {
    return noteFor(booking, member, "manual_hold");
  }
  const competingPick = picks.find(
    (pick) =>
      pick.stockItemId === member.id &&
      pick.listingAttendeeId !== booking.listingAttendeeId &&
      windowsOverlap(
        booking.window,
        requiredMapValue(groupBookingsById, pick.listingAttendeeId).window,
      ),
  );
  if (competingPick !== undefined) {
    return noteFor(
      booking,
      member,
      "claimed_by_order",
      competingPick.listingAttendeeId,
    );
  }
  const competingFixed = claims.find(
    (alloc) =>
      alloc.listingAttendeeId !== undefined &&
      alloc.listingAttendeeId !== booking.listingAttendeeId &&
      windowsOverlap(booking.window, alloc.window),
  );
  if (competingFixed?.listingAttendeeId !== undefined) {
    return noteFor(
      booking,
      member,
      "claimed_by_order",
      competingFixed.listingAttendeeId,
    );
  }
  const shortAcc = ctx.requiredFor(member.id).find((acc) => {
    const accItem = requiredMapValue(ctx.itemsById, acc.itemId);
    const accFree = freeQuantityOnWindow(
      accItem,
      ctx.activeByItem.get(accItem.id) ?? [],
      picks
        .filter((p) => p.stockItemId === accItem.id)
        .map((p) => ({
          quantity: p.quantity,
          status: "reserved" as const,
          window: requiredMapValue(groupBookingsById, p.listingAttendeeId)
            .window,
        })),
      booking.window,
      ctx.today,
    );
    return acc.quantityRequired > accFree;
  });
  return shortAcc === undefined
    ? null
    : noteFor(
        booking,
        member,
        "accessory_shortage",
        null,
        requiredMapValue(ctx.itemsById, shortAcc.itemId).sku,
      );
};

/** Explain why tempting alternative pool members were ruled out in `picks`. */
export const explainGroupNotes = ({
  ctx,
  group,
  picks,
}: GroupPicksInput): readonly PlanConstraintNote[] => {
  const groupBookingsById = indexGroupBookings(group);
  const pickedSetByBooking = groupByBooking(picks);
  return group.flatMap((row) => {
    if (row.remPools.size === 0) return [];
    const pickedItemIds = new Set(
      requiredMapValue(pickedSetByBooking, row.booking.listingAttendeeId).map(
        (pick) => pick.stockItemId,
      ),
    );
    return [...row.remPools.keys()].flatMap((poolId) =>
      sortById(requiredMapValue(ctx.membersByPool, poolId))
        .filter((member) => !pickedItemIds.has(member.id))
        .flatMap((member) => {
          const note = explainAlternative(
            ctx,
            row.booking,
            member,
            groupBookingsById,
            picks,
          );
          return note === null ? [] : [note];
        }),
    );
  });
};

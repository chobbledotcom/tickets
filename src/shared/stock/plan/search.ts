// effects: pure
/** Cross-order feasibility planner: groups competing outstanding orders,
 *  searches pool-member assignments under a bounded node budget, and verifies
 *  every candidate through the shared feasibility checker. */

import { groupToMap, sumOf } from "#fp";
import { addDays, dateRange } from "#shared/dates.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import type { ActiveAllocationInterval } from "#shared/stock/allocations/rules.ts";
import { mergeItemCounts } from "#shared/stock/forecast/demand.ts";
import {
  type AnalyzedBooking,
  type DayExcessByItem,
  explainGroupNotes,
  freeQuantityOnWindow,
  intersectDeficits,
  leafOverflows,
  type PlannerContext,
  provenLeafDeficit,
  provenRootDeficit,
  usablePoolMembers,
} from "#shared/stock/plan/explain.ts";
import {
  analyzeBookingsInContext,
  connectedComponentsOf,
  createPlannerContext,
} from "#shared/stock/plan/groups.ts";
import {
  type ForecastPlanGroup,
  type ProposedPick,
  planGroupId,
  type StockPlanResult,
  sortProposedPicks,
} from "#shared/stock/plan/result.ts";
import { buildGroupReviewFacts } from "#shared/stock/plan/review.ts";
import {
  activeBookingsOf,
  bookingWindowsDates,
  exactItemRequirementsForBooking,
  type PlanSnapshotInput,
  verifyGroupPlan,
} from "#shared/stock/plan/verify.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** Default search node ceiling for one connected planning group. */
export const DEFAULT_PLANNER_NODE_BUDGET = 2000;

type PoolDecisionSlot = {
  readonly booking: AnalyzedBooking;
  readonly needed: number;
  readonly poolId: number;
};

type PoolCombo = readonly (readonly [itemId: number, quantity: number])[];

type ChosenPoolMap = ReadonlyMap<number, ReadonlyMap<number, number>>;

type SearchTarget = {
  readonly ctx: PlannerContext;
  readonly days: readonly DateString[];
  readonly group: readonly AnalyzedBooking[];
};

type SearchProgress = {
  readonly evaluatedLeaves: number;
  readonly leafDeficits: DayExcessByItem | null;
  readonly nodesUsed: number;
};

type SearchOutcome =
  | {
      readonly kind: "suggested";
      readonly nodesUsed: number;
      readonly picks: readonly ProposedPick[];
    }
  | { readonly kind: "not_verified"; readonly nodesUsed: number }
  | ({ readonly kind: "no_solution" } & SearchProgress);

const enumerateCombos = (
  options: readonly { readonly itemId: number; readonly maxTake: number }[],
  needed: number,
  index: number,
  limit: number,
): readonly PoolCombo[] => {
  if (needed === 0) return [[]];
  if (index >= options.length || limit <= 0) return [];
  const current = requireValue(options[index], "Missing pool combo option");
  const maxHere = Math.min(needed, current.maxTake);
  const suffixMax = sumOf((opt: (typeof options)[number]) => opt.maxTake)(
    options.slice(index + 1),
  );
  const minHere = Math.max(0, needed - suffixMax);
  const takes = Array.from(
    { length: Math.max(0, maxHere - minHere + 1) },
    (_, offset) => maxHere - offset,
  );
  return takes
    .flatMap((qty) => {
      // recursion-ignore: bounded by pool member count and remaining node budget
      const tails = enumerateCombos(options, needed - qty, index + 1, limit);
      return qty === 0
        ? tails
        : tails.map((tail) => [[current.itemId, qty] as const, ...tail]);
    })
    .slice(0, limit);
};

const tentativeIntervalsFor = (
  group: readonly AnalyzedBooking[],
  chosenByBooking: ChosenPoolMap,
): ReadonlyMap<number, readonly ActiveAllocationInterval[]> => {
  const entries = group.flatMap((row) => {
    const chosen = chosenByBooking.get(row.booking.listingAttendeeId);
    const merged = chosen
      ? mergeItemCounts(row.remDirect, chosen)
      : row.remDirect;
    return [...merged.entries()].map(([itemId, quantity]) => ({
      itemId,
      row: {
        quantity,
        status: "reserved" as const,
        window: row.booking.window,
      },
    }));
  });
  return groupToMap(
    (entry: (typeof entries)[number]) => entry.itemId,
    (entry) => entry.row,
  )(entries);
};

const withBookingChoice = (
  chosenByBooking: ChosenPoolMap,
  bookingId: number,
  merged: ReadonlyMap<number, number>,
): ChosenPoolMap => new Map([...chosenByBooking, [bookingId, merged]]);

const buildLeafPicks = (
  ctx: PlannerContext,
  group: readonly AnalyzedBooking[],
  chosenByBooking: ChosenPoolMap,
): readonly ProposedPick[] =>
  sortProposedPicks(
    group.flatMap((row) => {
      const extraPool =
        chosenByBooking.get(row.booking.listingAttendeeId) ?? new Map();
      const poolMemberRoots = mergeItemCounts(row.fixedPoolRoots, extraPool);
      const exact = exactItemRequirementsForBooking({
        directNeeds: row.directNeeds,
        poolMemberRoots,
        requiredFor: ctx.requiredFor,
      });
      return [...exact.entries()].flatMap(([stockItemId, needed]) => {
        const remaining = needed - (row.fixedByItem.get(stockItemId) ?? 0);
        return remaining > 0
          ? [
              {
                listingAttendeeId: row.booking.listingAttendeeId,
                quantity: remaining,
                stockItemId,
              },
            ]
          : [];
      });
    }),
  );

const slotCandidates = (
  ctx: PlannerContext,
  slot: PoolDecisionSlot,
  tentative: ReadonlyMap<number, readonly ActiveAllocationInterval[]>,
  limit: number,
): readonly PoolCombo[] => {
  const options = usablePoolMembers(ctx, slot.poolId)
    .map((item) => {
      const free = freeQuantityOnWindow(
        item,
        ctx.activeByItem.get(item.id) ?? [],
        tentative.get(item.id) ?? [],
        slot.booking.booking.window,
        ctx.today,
      );
      return {
        itemId: item.id,
        maxTake:
          item.trackingMode === UNIT_TRACKING_MODE
            ? Math.min(UNIT_QUANTITY, free)
            : free,
      };
    })
    .filter((opt) => opt.maxTake > 0);
  return enumerateCombos(options, slot.needed, 0, limit);
};

const chooseMrvSlot = (
  ctx: PlannerContext,
  slots: readonly PoolDecisionSlot[],
  tentative: ReadonlyMap<number, readonly ActiveAllocationInterval[]>,
  budgetLeft: number,
) =>
  firstOf(
    slots
      .map((slot, index) => ({
        combos: slotCandidates(ctx, slot, tentative, budgetLeft + 1),
        index,
        slot,
      }))
      .toSorted(
        (a, b) =>
          a.combos.length - b.combos.length ||
          a.slot.booking.booking.window.startDay.localeCompare(
            b.slot.booking.booking.window.startDay,
          ) ||
          a.slot.booking.booking.listingAttendeeId -
            b.slot.booking.booking.listingAttendeeId ||
          a.slot.poolId - b.slot.poolId,
      ),
    "Missing MRV decision slot",
  )[0];

const snapshotForGroup = (
  ctx: PlannerContext,
  group: readonly AnalyzedBooking[],
): PlanSnapshotInput => ({
  allocations: ctx.allocations,
  bookings: group.map((row) => row.booking),
  catalog: ctx.catalog,
  today: ctx.today,
});

const evaluateLeaf = (
  { ctx, days, group }: SearchTarget,
  chosenByBooking: ChosenPoolMap,
  state: SearchProgress,
): SearchOutcome => {
  const nextNodes = state.nodesUsed + 1;
  const picks = buildLeafPicks(ctx, group, chosenByBooking);
  const verified = verifyGroupPlan({ ...snapshotForGroup(ctx, group), picks });
  if (verified.ok) {
    return { kind: "suggested", nodesUsed: nextNodes, picks };
  }
  return {
    evaluatedLeaves: state.evaluatedLeaves + 1,
    kind: "no_solution",
    leafDeficits: intersectDeficits(
      state.leafDeficits,
      leafOverflows({ ctx, group, picks }, days),
    ),
    nodesUsed: nextNodes,
  };
};

const searchSlots = (
  target: SearchTarget,
  slots: readonly PoolDecisionSlot[],
  chosenByBooking: ChosenPoolMap,
  state: SearchProgress,
): SearchOutcome => {
  const { ctx, group } = target;
  if (state.nodesUsed >= ctx.nodeBudget) {
    return { kind: "not_verified", nodesUsed: state.nodesUsed };
  }
  if (slots.length === 0) return evaluateLeaf(target, chosenByBooking, state);
  const tentative = tentativeIntervalsFor(group, chosenByBooking);
  const picked = chooseMrvSlot(
    ctx,
    slots,
    tentative,
    ctx.nodeBudget - state.nodesUsed,
  );
  if (picked.combos.length === 0) {
    return { kind: "no_solution", ...state };
  }
  const rest = slots.filter((_, index) => index !== picked.index);
  const bookingId = picked.slot.booking.booking.listingAttendeeId;
  const priorForBooking = chosenByBooking.get(bookingId) ?? new Map();
  return picked.combos.reduce<SearchOutcome>(
    (acc, combo) => {
      if (acc.kind !== "no_solution") return acc;
      if (acc.nodesUsed >= ctx.nodeBudget) {
        return { kind: "not_verified", nodesUsed: acc.nodesUsed };
      }
      const nextChosen = withBookingChoice(
        chosenByBooking,
        bookingId,
        new Map([...priorForBooking, ...combo]),
      );
      // recursion-ignore: bounded by fixed group decision depth and node budget
      return searchSlots(target, rest, nextChosen, {
        evaluatedLeaves: acc.evaluatedLeaves,
        leafDeficits: acc.leafDeficits,
        nodesUsed: acc.nodesUsed + 1,
      });
    },
    { kind: "no_solution", ...state },
  );
};

const solveComponent = (
  ctx: PlannerContext,
  group: readonly AnalyzedBooking[],
): ForecastPlanGroup => {
  const bookingIds = group
    .map((row) => row.booking.listingAttendeeId)
    .toSorted((a, b) => a - b);
  const dates = bookingWindowsDates(group.map((row) => row.booking.window));
  const slots: readonly PoolDecisionSlot[] = group.flatMap((row) =>
    [...row.remPools.entries()].map(([poolId, needed]) => ({
      booking: row,
      needed,
      poolId,
    })),
  );
  const outcome = searchSlots({ ctx, days: dates, group }, slots, new Map(), {
    evaluatedLeaves: 0,
    leafDeficits: null,
    nodesUsed: 0,
  });
  const result: StockPlanResult =
    outcome.kind === "suggested"
      ? { kind: "suggested", picks: outcome.picks }
      : outcome.kind === "not_verified"
        ? { kind: "not_verified" }
        : (provenRootDeficit(ctx, group, dates) ??
          provenLeafDeficit(outcome.evaluatedLeaves, outcome.leafDeficits) ?? {
            kind: "incompatible",
          });
  const notes =
    result.kind === "suggested"
      ? explainGroupNotes({ ctx, group, picks: result.picks })
      : [];
  const review =
    result.kind === "suggested"
      ? buildGroupReviewFacts(snapshotForGroup(ctx, group))
      : null;
  return {
    bookingIds,
    dates,
    groupId: planGroupId(bookingIds),
    notes,
    result,
    review,
  };
};

/** Solve connected groups of outstanding dated bookings touching `displayDays`,
 *  including competing orders whose dates overlap any group booking even
 *  beyond `displayDays`. */
export const planForecastGroups = (
  input: PlanSnapshotInput & {
    readonly displayDays: readonly DateString[];
    readonly nodeBudget?: number;
  },
): readonly ForecastPlanGroup[] => {
  const ctx = createPlannerContext(
    input,
    input.nodeBudget ?? DEFAULT_PLANNER_NODE_BUDGET,
  );
  const outstanding = analyzeBookingsInContext(
    ctx,
    activeBookingsOf(input.bookings),
  ).filter((row) => row.hasOutstanding);
  const displayDaySet = new Set(input.displayDays);
  const components = connectedComponentsOf(outstanding).filter((group) =>
    group.some((row) =>
      dateRange(
        row.booking.window.startDay,
        addDays(row.booking.window.endDay, -1),
      ).some((day) => displayDaySet.has(day)),
    ),
  );
  return components.map((group) => solveComponent(ctx, group));
};

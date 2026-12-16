// effects: pure
/** Cross-order feasibility planner: groups competing outstanding orders,
 *  searches pool-member assignments under a bounded node budget, and verifies
 *  every candidate through the shared feasibility checker. */

import { groupToMap, type IterateStep, iterateUntil, sumOf } from "#fp";
import { addDays, dateRange } from "#shared/dates.ts";
import type { ActiveAllocationInterval } from "#shared/stock/allocations/rules.ts";
import { mergeItemCounts } from "#shared/stock/forecast/demand.ts";
import {
  choosePoolSlot,
  expandPoolChoice,
  firstPoolChoice,
  type PoolChoice,
  type PoolDecisionSlot,
} from "#shared/stock/plan/candidates.ts";
import {
  type AnalyzedBooking,
  type DayExcessByItem,
  explainGroupNotes,
  intersectDeficits,
  leafOverflows,
  type PlannerContext,
  provenLeafDeficit,
  provenRootDeficit,
} from "#shared/stock/plan/explain.ts";
import {
  createPlannerContext,
  outstandingGroups,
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
  bookingWindowsDates,
  exactItemRequirementsForBooking,
  type PlanSnapshotInput,
  verifyGroupPlan,
} from "#shared/stock/plan/verify.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** Default search node ceiling for one connected planning group. */
export const DEFAULT_PLANNER_NODE_BUDGET = 2000;

type ChosenPoolMap = ReadonlyMap<number, ReadonlyMap<number, number>>;

type SearchTarget = {
  readonly ctx: PlannerContext;
  readonly days: readonly DateString[];
  readonly group: readonly AnalyzedBooking[];
};

type SearchBranch = {
  readonly chosen: ChosenPoolMap;
  readonly slots: readonly PoolDecisionSlot[];
  readonly choice: PoolChoice | null;
  readonly retry: SearchBranch | null;
};

type SearchProgress = {
  readonly branch: SearchBranch | null;
  readonly evaluatedLeaves: number;
  readonly leafDeficits: DayExcessByItem | null;
  readonly remaining: number;
};

type SearchStep = IterateStep<SearchProgress, StockPlanResult>;
type BranchStep = (
  target: SearchTarget,
  branch: SearchBranch,
  state: SearchProgress,
) => SearchStep;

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

/** Keep only the next alternative at each depth. Branches share their prior choices. */
const expandBranch = (
  branch: SearchBranch,
  choice: PoolChoice,
): SearchBranch => {
  const { alternative, items, next } = expandPoolChoice(choice);
  const retry =
    alternative === null ? branch.retry : { ...branch, choice: alternative };
  if (next !== null) return { ...branch, choice: next, retry };
  const prior = branch.chosen.get(choice.bookingId) ?? [];
  const merged = new Map([...prior, ...items]);
  return {
    choice: null,
    chosen: new Map([...branch.chosen, [choice.bookingId, merged]]),
    retry,
    slots: branch.slots,
  };
};

const startSlot: BranchStep = ({ ctx, group }, branch, state) => {
  const selected = choosePoolSlot(ctx, branch.slots, state.remaining);
  if (selected === null) return { done: true, value: { kind: "not_verified" } };
  const { slot, remaining } = selected;
  const tentative = tentativeIntervalsFor(group, branch.chosen);
  const choice = firstPoolChoice(ctx, slot, tentative);
  const next =
    choice === null
      ? branch.retry
      : {
          ...branch,
          choice,
          slots: branch.slots.filter((other) => other !== slot),
        };
  return { done: false, next: { ...state, branch: next, remaining } };
};

const snapshotForGroup = (
  ctx: PlannerContext,
  group: readonly AnalyzedBooking[],
): PlanSnapshotInput => ({
  allocations: ctx.allocations,
  bookings: group.map((row) => row.booking),
  catalog: ctx.catalog,
  today: ctx.today,
});

const evaluateLeaf: BranchStep = ({ ctx, days, group }, branch, state) => {
  const picks = buildLeafPicks(ctx, group, branch.chosen);
  const verified = verifyGroupPlan({ ...snapshotForGroup(ctx, group), picks });
  if (verified.ok) {
    return { done: true, value: { kind: "suggested", picks } };
  }
  return {
    done: false,
    next: {
      branch: branch.retry,
      evaluatedLeaves: state.evaluatedLeaves + 1,
      leafDeficits: intersectDeficits(
        state.leafDeficits,
        leafOverflows({ ctx, group, picks }, days),
      ),
      remaining: state.remaining - 1,
    },
  };
};

const searchStep = (
  target: SearchTarget,
  state: SearchProgress,
): SearchStep => {
  const { branch, remaining } = state;
  if (branch === null) {
    const { ctx, days, group } = target;
    const value = provenRootDeficit(ctx, group, days) ??
      provenLeafDeficit(state.evaluatedLeaves, state.leafDeficits) ?? {
        kind: "incompatible" as const,
      };
    return { done: true, value };
  }
  if (remaining <= 0) return { done: true, value: { kind: "not_verified" } };
  if (branch.choice === null) {
    return branch.slots.length === 0
      ? evaluateLeaf(target, branch, state)
      : startSlot(target, branch, state);
  }
  return {
    done: false,
    next: {
      ...state,
      branch: expandBranch(branch, branch.choice),
      remaining: remaining - 1,
    },
  };
};

const searchSlots = (target: SearchTarget): StockPlanResult => {
  const count = sumOf((row: AnalyzedBooking) => row.remPools.size)(
    target.group,
  );
  if (count > target.ctx.nodeBudget) return { kind: "not_verified" };
  const slots: readonly PoolDecisionSlot[] = target.group.flatMap((row) =>
    [...row.remPools.entries()].map(([poolId, needed]) => ({
      booking: row,
      needed,
      poolId,
    })),
  );
  return iterateUntil<SearchProgress, StockPlanResult>(
    {
      branch: { choice: null, chosen: new Map(), retry: null, slots },
      evaluatedLeaves: 0,
      leafDeficits: null,
      remaining: target.ctx.nodeBudget,
    },
    (state) => searchStep(target, state),
  );
};

const solveComponent = (
  ctx: PlannerContext,
  group: readonly AnalyzedBooking[],
  incompleteBookingIds: ReadonlySet<number> | undefined,
): ForecastPlanGroup => {
  const bookingIds = group
    .map((row) => row.booking.listingAttendeeId)
    .toSorted((a, b) => a - b);
  const dates = bookingWindowsDates(group.map((row) => row.booking.window));
  const incomplete =
    incompleteBookingIds !== undefined &&
    bookingIds.some((id) => incompleteBookingIds.has(id));
  const result: StockPlanResult = incomplete
    ? { kind: "not_verified" }
    : searchSlots({ ctx, days: dates, group });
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
    readonly incompleteBookingIds?: ReadonlySet<number> | undefined;
    readonly nodeBudget?: number;
  },
): readonly ForecastPlanGroup[] => {
  const ctx = createPlannerContext(
    input,
    input.nodeBudget ?? DEFAULT_PLANNER_NODE_BUDGET,
  );
  const displayDaySet = new Set(input.displayDays);
  const components = outstandingGroups(ctx, input.bookings).filter((group) =>
    group.some((row) =>
      dateRange(
        row.booking.window.startDay,
        addDays(row.booking.window.endDay, -1),
      ).some((day) => displayDaySet.has(day)),
    ),
  );
  return components.map((group) =>
    solveComponent(ctx, group, input.incompleteBookingIds),
  );
};

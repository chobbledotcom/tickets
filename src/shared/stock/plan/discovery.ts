// effects: pure
/** Follow only demand that competes with the displayed or reviewed orders. */

import { type IterateStep, once } from "#fp";
import {
  type BookingWindow,
  windowsOverlap,
} from "#shared/stock/allocations/rules.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import type { AnalyzedBooking } from "#shared/stock/plan/explain.ts";
import {
  analyzeBooking,
  connectedComponentsOf,
  createPlannerContext,
} from "#shared/stock/plan/groups.ts";
import {
  activeBookingsOf,
  groupByBooking,
  type PlanBooking,
  type PlanSnapshotInput,
} from "#shared/stock/plan/verify.ts";

// Each extension costs one database round trip inside the same snapshot.
const MAX_EXTENSIONS = 8;

type DiscoveryStep = {
  readonly covered: BookingWindow;
  readonly extensions: number;
  readonly outstanding: readonly AnalyzedBooking[];
};

export type DiscoveryScope = {
  readonly discoveryOverflow: KitQuantityOverflow | null;
  readonly incompleteBookingIds: ReadonlySet<number>;
  readonly planningBookingIds: ReadonlySet<number>;
};

const outside = (window: PlanBooking["window"], covered: BookingWindow) =>
  covered === null ||
  window.startDay < covered.startDay ||
  window.endDay > covered.endDay;

const extend = (
  covered: BookingWindow,
  { booking: { window } }: AnalyzedBooking,
) => ({
  endDay:
    covered === null || window.endDay > covered.endDay
      ? window.endDay
      : covered.endDay,
  startDay:
    covered === null || window.startDay < covered.startDay
      ? window.startDay
      : covered.startDay,
});

const idsOf = (group: readonly AnalyzedBooking[]) =>
  group.map(({ booking }) => booking.listingAttendeeId);

/** The initial approval read holds only live targets and active allocations.
 *  A valid review has one component, so unrelated target IDs cannot widen it. */
export const groupDiscovery = (
  input: Omit<PlanSnapshotInput, "bookings">,
  display: BookingWindow,
  targets: readonly number[],
) => {
  const targetIds = new Set(targets);
  const analysis = once(() => ({
    ctx: createPlannerContext(input, 0),
    fixed: groupByBooking(input.allocations),
  }));
  const isRoot = ({ booking }: AnalyzedBooking) =>
    display === null
      ? booking.listingAttendeeId === targets[0]
      : windowsOverlap(booking.window, display);
  const initial: DiscoveryStep = {
    covered: display,
    extensions: 0,
    outstanding: [],
  };
  const advance = (
    step: DiscoveryStep,
    batch: readonly PlanBooking[],
  ): IterateStep<DiscoveryStep, DiscoveryScope> => {
    const { covered, extensions } = step;
    // Later queries omit dates already read. The target rows came by ID.
    const candidates = batch.filter((booking) => {
      if (targetIds.has(booking.listingAttendeeId)) return extensions === 0;
      return covered !== null && windowsOverlap(booking.window, covered);
    });
    // No order can lead outside a complete first page. Leave analysis to search.
    if (
      extensions === 0 &&
      candidates.every(({ window }) => !outside(window, covered))
    ) {
      return {
        done: true,
        value: {
          discoveryOverflow: null,
          incompleteBookingIds: new Set(),
          planningBookingIds: new Set(
            candidates.map((row) => row.listingAttendeeId),
          ),
        },
      };
    }
    const { ctx, fixed } = analysis();
    const added = readKitQuantity(() =>
      activeBookingsOf(candidates).map((booking) =>
        analyzeBooking(
          ctx,
          booking,
          fixed.get(booking.listingAttendeeId) ?? [],
        ),
      ),
    );
    if (added instanceof KitQuantityOverflow) {
      return {
        done: true,
        value: {
          discoveryOverflow: added,
          incompleteBookingIds: new Set(),
          planningBookingIds: new Set(),
        },
      };
    }
    const outstanding = step.outstanding.concat(
      added.filter((row) => row.hasOutstanding),
    );
    const groups = connectedComponentsOf(outstanding).filter((group) =>
      group.some(isRoot),
    );
    const open = groups.filter((group) =>
      group.some(({ booking }) => outside(booking.window, covered)),
    );
    if (open.length > 0 && extensions < MAX_EXTENSIONS) {
      return {
        done: false,
        next: {
          covered: open.flat().reduce<BookingWindow>(extend, covered),
          extensions: extensions + 1,
          outstanding,
        },
      };
    }
    return {
      done: true,
      value: {
        discoveryOverflow: null,
        incompleteBookingIds: new Set(open.flatMap(idsOf)),
        planningBookingIds: new Set([...targets, ...groups.flatMap(idsOf)]),
      },
    };
  };
  return { advance, initial };
};

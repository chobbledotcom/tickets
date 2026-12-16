// effects: pure
/** Half-open calendar custody intervals and sweep-line overlap math shared by
 *  availability checks, pickers, forecast supply, and anomaly scans. */

import { requiredMapValue, sumOf } from "#fp";
import {
  type ActiveAllocationInterval,
  type BookingWindow,
  isWindowOverdueOn,
  windowStartDay,
} from "#shared/stock/allocations.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** Extra calendar custody outside a checked-out allocation's booked window:
 *  `until` for an early handover (`[today, startDay)`), `until_return` for an
 *  overdue loan (`[today, +inf)`), and `none` when on time or undated. */
export type ExtraCustodyDays =
  | {
      readonly endDay: DateString;
      readonly kind: "until";
      readonly startDay: DateString;
    }
  | { readonly kind: "until_return"; readonly startDay: DateString }
  | { readonly kind: "none" };

/** Derive extra custody days outside `window` when physically checked out on `today`. */
export const extraCustodyDays = (
  window: BookingWindow,
  today: DateString,
): ExtraCustodyDays => {
  if (window !== null && today < window.startDay) {
    return { endDay: window.startDay, kind: "until", startDay: today };
  }
  if (isWindowOverdueOn(window, today)) {
    return { kind: "until_return", startDay: today };
  }
  return { kind: "none" };
};

/** Whether a checked-out allocation's extra custody outside its booked window
 *  covers calendar day `date` as of site date `today`. */
export const extraCustodyCoversDay = (
  window: BookingWindow,
  today: DateString,
  date: DateString,
): boolean => {
  const extra = extraCustodyDays(window, today);
  if (extra.kind === "until") {
    return extra.startDay <= date && date < extra.endDay;
  }
  return extra.kind === "until_return" && extra.startDay <= date;
};

type CustodySpan =
  | { readonly kind: "unbounded" }
  | {
      readonly endDay: DateString;
      readonly kind: "bounded";
      readonly startDay: DateString;
    }
  | { readonly kind: "from"; readonly startDay: DateString };

const allocationOccupancySpans = (
  row: Pick<ActiveAllocationInterval, "status" | "window">,
  today?: DateString,
): readonly CustodySpan[] => {
  if (row.window === null) return [{ kind: "unbounded" }];
  const booked: CustodySpan = {
    endDay: row.window.endDay,
    kind: "bounded",
    startDay: row.window.startDay,
  };
  if (today === undefined || row.status !== "checked_out") return [booked];
  const extra = extraCustodyDays(row.window, today);
  if (extra.kind === "until") {
    return [
      {
        endDay: row.window.endDay,
        kind: "bounded",
        startDay: extra.startDay,
      },
    ];
  }
  if (extra.kind === "until_return") {
    return [booked, { kind: "from", startDay: extra.startDay }];
  }
  return [booked];
};

type DayDelta = {
  readonly day: DateString;
  readonly delta: number;
};

type ClippedSpan = {
  readonly events: readonly DayDelta[];
  readonly unbounded: number;
};

const clipped = (events: readonly DayDelta[], unbounded = 0): ClippedSpan => ({
  events,
  unbounded,
});

const EMPTY_CLIPPED: ClippedSpan = clipped([]);

const clipFromSpan = (
  startDay: DateString,
  quantity: number,
  target: BookingWindow,
): ClippedSpan => {
  if (target === null) return clipped([{ day: startDay, delta: quantity }]);
  if (startDay >= target.endDay) return EMPTY_CLIPPED;
  const clamped = startDay > target.startDay ? startDay : target.startDay;
  return clipped([{ day: clamped, delta: quantity }]);
};

const clipBoundedSpan = (
  spanStart: DateString,
  spanEnd: DateString,
  quantity: number,
  target: BookingWindow,
): ClippedSpan => {
  if (
    target !== null &&
    (spanStart >= target.endDay || spanEnd <= target.startDay)
  ) {
    return EMPTY_CLIPPED;
  }
  const startDay =
    target !== null && target.startDay > spanStart
      ? target.startDay
      : spanStart;
  const endDay =
    target !== null && target.endDay < spanEnd ? target.endDay : spanEnd;
  return clipped([
    { day: startDay, delta: quantity },
    { day: endDay, delta: -quantity },
  ]);
};

const clipSpanToTarget = (
  span: CustodySpan,
  quantity: number,
  target: BookingWindow,
): ClippedSpan => {
  if (span.kind === "unbounded") return clipped([], quantity);
  if (span.kind === "from") {
    return clipFromSpan(span.startDay, quantity, target);
  }
  return clipBoundedSpan(span.startDay, span.endDay, quantity, target);
};

const collectSpanEvents = (
  rows: readonly ActiveAllocationInterval[],
  target: BookingWindow,
  today?: DateString,
): {
  readonly deltasByDay: ReadonlyMap<DateString, number>;
  readonly unbounded: number;
} => {
  const clipped = rows.flatMap((row) =>
    allocationOccupancySpans(row, today).map((span) =>
      clipSpanToTarget(span, row.quantity, target),
    ),
  );
  const grouped = Map.groupBy(
    clipped.flatMap((entry) => entry.events),
    (event) => event.day,
  );
  return {
    deltasByDay: new Map(
      [...grouped.entries()].map(([day, list]) => [
        day,
        sumOf((event: DayDelta) => event.delta)(list),
      ]),
    ),
    unbounded: sumOf((entry: (typeof clipped)[number]) => entry.unbounded)(
      clipped,
    ),
  };
};

/** Exact simultaneous peak quantity across active allocations whose occupancy
 *  overlaps `target`. When `today` is supplied, checked-out rows include their
 *  extra early or overdue custody days without rewriting past days. */
export const peakOverlappingQuantity = (
  existing: readonly ActiveAllocationInterval[],
  target: BookingWindow,
  today?: DateString,
): { readonly conflictDay: DateString | null; readonly peak: number } => {
  const { deltasByDay, unbounded } = collectSpanEvents(existing, target, today);
  const days = [...deltasByDay.keys()].toSorted();
  const sweep = days.reduce<{
    readonly conflictDay: DateString | null;
    readonly current: number;
    readonly peak: number;
  }>(
    (state, day) => {
      const current = state.current + requiredMapValue(deltasByDay, day);
      return current > state.peak
        ? { conflictDay: day, current, peak: current }
        : { conflictDay: state.conflictDay, current, peak: state.peak };
    },
    { conflictDay: null, current: 0, peak: 0 },
  );
  return {
    conflictDay:
      sweep.conflictDay !== null ? sweep.conflictDay : windowStartDay(target),
    peak: unbounded + sweep.peak,
  };
};

/** Earliest day where `existing` plus all `proposals` together exceed `capacity`. */
export const findAllocationCapacityConflict = (input: {
  readonly capacity: number;
  readonly existing: readonly ActiveAllocationInterval[];
  readonly proposals: readonly ActiveAllocationInterval[];
  readonly today: DateString;
}): {
  readonly conflictDay: DateString | null;
  readonly existingUsed: number;
  readonly proposalRequested: number;
} | null => {
  const ex = collectSpanEvents(input.existing, null, input.today);
  const pr = collectSpanEvents(input.proposals, null, input.today);
  if (pr.unbounded > 0 && ex.unbounded + pr.unbounded > input.capacity) {
    return {
      conflictDay: null,
      existingUsed: ex.unbounded,
      proposalRequested: pr.unbounded,
    };
  }
  const days = [
    ...new Set([...ex.deltasByDay.keys(), ...pr.deltasByDay.keys()]),
  ].toSorted();
  const step = days.reduce<{
    readonly conflict: {
      readonly conflictDay: DateString;
      readonly existingUsed: number;
      readonly proposalRequested: number;
    } | null;
    readonly existing: number;
    readonly proposal: number;
  }>(
    (state, day) => {
      if (state.conflict !== null) return state;
      const existing = state.existing + (ex.deltasByDay.get(day) ?? 0);
      const proposal = state.proposal + (pr.deltasByDay.get(day) ?? 0);
      return proposal > 0 && existing + proposal > input.capacity
        ? {
            conflict: {
              conflictDay: day,
              existingUsed: existing,
              proposalRequested: proposal,
            },
            existing,
            proposal,
          }
        : { conflict: null, existing, proposal };
    },
    { conflict: null, existing: ex.unbounded, proposal: pr.unbounded },
  );
  return step.conflict;
};

// effects: pure
/** Pure batch checkout conflict checks and order handover readiness. */

import { mapNotNullish, partition, sumOf, unique } from "#fp";
import { idSet } from "#shared/fp-records.ts";
import { itemAt } from "#shared/required-value.ts";
import type { StockHold } from "#shared/stock/holds.ts";
import {
  allocationSpan,
  isPastUnresolvedReservation,
  type LossAllocationRow,
  liveHoldSpan,
  spanDeltas,
  sumDeltas,
} from "#shared/stock/loss-impact.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import {
  type TrackingMode,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** Maximum external customer links shown per blocker on the Stock tab. */
export const MAX_BLOCKER_LINKS = 5;

export type HandoverClaim = LossAllocationRow & {
  readonly attendeeId: number;
};

type HandoverHold = Pick<StockHold, "firstDay" | "lastDay" | "quantity">;

export type HandoverReservation = {
  readonly active: readonly HandoverClaim[];
  readonly holds: readonly HandoverHold[];
  readonly id: number;
  readonly item: {
    readonly quantity: number;
    readonly status: StockItemStatus;
    readonly trackingMode: TrackingMode;
  };
  readonly lastDay: DateString | null;
  readonly quantity: number;
  readonly sku: string;
  readonly stockItemId: number;
  readonly today: DateString;
};

export type CheckoutBlocker =
  | {
      readonly attendeeIds: readonly number[];
      readonly day: DateString;
      readonly reason: "claimed";
      readonly sku: string;
    }
  | {
      readonly day: DateString;
      readonly reason: "ended";
      readonly sku: string;
    }
  | {
      readonly attendeeIds: readonly number[];
      readonly reason: "out";
      readonly sku: string;
    }
  | {
      readonly reason: "unavailable";
      readonly sku: string;
    };

export type LineHandover = {
  readonly blockers: readonly CheckoutBlocker[];
  readonly broken: boolean;
  readonly checkedOut: boolean;
  readonly reservations: readonly HandoverReservation[];
  readonly unassigned: boolean;
};

export type HandoverView = Pick<LineHandover, "blockers" | "reservations"> & {
  readonly status: "blocked" | "out" | "partial" | "ready" | null;
  readonly unassigned: boolean;
};

type InclusiveSpan = {
  readonly firstDay: DateString;
  readonly lastDay: DateString | null;
  readonly quantity: number;
};

const totalQuantity = sumOf(
  (row: { readonly quantity: number }) => row.quantity,
);

const claimSpan = (
  claim: HandoverClaim,
  today: DateString,
): InclusiveSpan | null => {
  if (isPastUnresolvedReservation(claim, today)) return null;
  const span = allocationSpan(claim, today);
  return {
    firstDay: span.firstDay ?? today,
    lastDay: span.lastDay,
    quantity: span.quantity,
  };
};

const spanCoversDay = (span: InclusiveSpan, day: DateString): boolean =>
  span.firstDay <= day && (span.lastDay === null || span.lastDay >= day);

const findConflictDay = (
  existing: readonly InclusiveSpan[],
  proposed: readonly InclusiveSpan[],
  capacity: number,
): DateString | null => {
  const existingDeltas = sumDeltas(existing.flatMap(spanDeltas));
  const proposedDeltas = sumDeltas(proposed.flatMap(spanDeltas));
  const days = unique([
    ...existingDeltas.keys(),
    ...proposedDeltas.keys(),
  ]).toSorted();
  const result = days.reduce<{
    readonly conflictDay: DateString | null;
    readonly existingUsed: number;
    readonly proposedUsed: number;
  }>(
    (state, day) => {
      if (state.conflictDay !== null) return state;
      const existingUsed = state.existingUsed + (existingDeltas.get(day) ?? 0);
      const proposedUsed = state.proposedUsed + (proposedDeltas.get(day) ?? 0);
      return proposedUsed > 0 && existingUsed + proposedUsed > capacity
        ? { conflictDay: day, existingUsed, proposedUsed }
        : { conflictDay: null, existingUsed, proposedUsed };
    },
    { conflictDay: null, existingUsed: 0, proposedUsed: 0 },
  );
  return result.conflictDay;
};

const earliestEndedDay = (
  rows: readonly HandoverReservation[],
): DateString | null =>
  mapNotNullish((row: HandoverReservation) => row.lastDay)(
    rows,
  ).toSorted()[0] ?? null;

const liveBlockersForItem = (
  live: readonly HandoverReservation[],
): CheckoutBlocker[] => {
  const { active, holds, item, sku, today } = itemAt(
    live,
    0,
    "Empty live stock group",
  );
  const ids = idSet(live);
  const others = active.filter((row) => !ids.has(row.id));
  const outOthers = others.filter((row) => row.status === "checked_out");
  const outBlocker = (): CheckoutBlocker[] => [
    {
      attendeeIds: unique(outOthers.map((row) => row.attendeeId)),
      reason: "out",
      sku,
    },
  ];
  if (
    item.trackingMode === UNIT_TRACKING_MODE &&
    item.status === "checked_out"
  ) {
    return outBlocker();
  }
  if (item.status !== "available") return [{ reason: "unavailable", sku }];
  if (
    outOthers.length > 0 &&
    totalQuantity(outOthers) + totalQuantity(live) > item.quantity
  ) {
    return outBlocker();
  }
  if (live.some((row) => row.quantity > item.quantity)) {
    return [{ reason: "unavailable", sku }];
  }
  const otherSpans = mapNotNullish((claim: HandoverClaim) => {
    const span = claimSpan(claim, today);
    return span ? { claim, span } : null;
  })(others);
  const holdSpans = mapNotNullish((hold: HandoverHold) =>
    liveHoldSpan(hold, today),
  )(holds);
  const proposedSpans = live.map((row) => ({
    firstDay: today,
    lastDay: row.lastDay,
    quantity: row.quantity,
  }));
  const conflictDay = findConflictDay(
    [...otherSpans.map((entry) => entry.span), ...holdSpans],
    proposedSpans,
    item.quantity,
  );
  if (conflictDay === null) return [];
  const conflicts = otherSpans.filter(({ span }) =>
    spanCoversDay(span, conflictDay),
  );
  return [
    {
      attendeeIds: unique(conflicts.map(({ claim }) => claim.attendeeId)),
      day: conflictDay,
      reason: "claimed",
      sku,
    },
  ];
};

const blockersForItem = (
  rows: readonly HandoverReservation[],
): CheckoutBlocker[] => {
  const { sku, today } = itemAt(rows, 0, "Empty stock group");
  const [ended, live] = partition(
    (row: HandoverReservation) => row.lastDay !== null && row.lastDay < today,
  )(rows);
  const endedDay = earliestEndedDay(ended);
  const endedBlockers: CheckoutBlocker[] = endedDay
    ? [{ day: endedDay, reason: "ended", sku }]
    : [];
  if (!live.length) return endedBlockers;
  return [...endedBlockers, ...liveBlockersForItem(live)];
};

/** Check all proposed reservations together, grouped by stock item. */
export const checkoutBlockers = (
  rows: readonly HandoverReservation[],
): CheckoutBlocker[] => {
  const groups = Map.groupBy(rows, (row) => row.stockItemId);
  return [...groups.values()].flatMap(blockersForItem);
};

const checkoutFor = (lines: readonly LineHandover[]) => {
  const only = lines.length === 1 ? lines[0] : undefined;
  const reservations =
    only?.reservations ?? lines.flatMap((line) => line.reservations);
  const blockers = only?.blockers ?? checkoutBlockers(reservations);
  return { blockers, reservations };
};

/** Summarize handover readiness across one or more booking lines. */
export const handoverFor = (lines: readonly LineHandover[]): HandoverView => {
  const { blockers, reservations } = checkoutFor(lines);
  const unassigned = lines.some((line) => line.unassigned);
  const out = lines.some((line) => line.checkedOut);
  const incomplete = unassigned || lines.some((line) => line.broken);
  const blocked = incomplete || blockers.length > 0;
  const status = (): HandoverView["status"] => {
    if (out) return reservations.length > 0 || incomplete ? "partial" : "out";
    if (blocked) return "blocked";
    return reservations.length > 0 ? "ready" : null;
  };
  return { blockers, reservations, status: status(), unassigned };
};

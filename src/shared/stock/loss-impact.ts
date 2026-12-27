// effects: pure
/** Before/after shortage analysis and preview token message for marking a
 *  checked-out stock allocation lost. Uses inclusive site calendar dates. */

import { maxOf } from "@std/collections/max-of";
import { pick } from "@std/collections/pick";
import { lazyRef, partition, requiredMapValue, sumByKey, sumOf } from "#fp";
import { addDays } from "#shared/dates.ts";
import { firstOf } from "#shared/required-value.ts";
import type { StockHold } from "#shared/stock/holds.ts";
import type { ActiveAllocationStatus } from "#shared/stock/machines.ts";
import {
  type TrackingMode,
  UNIT_QUANTITY,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const LOSS_WARNING_KINDS = [
  "bulk_future_shortage",
  "unit_future_reservations",
] as const;

export type LossAllocationRow = {
  readonly firstDay: DateString | null;
  readonly id: number;
  readonly lastDay: DateString | null;
  readonly quantity: number;
  readonly status: ActiveAllocationStatus;
};

export type LossHold = Pick<
  StockHold,
  "firstDay" | "id" | "lastDay" | "quantity" | "revision"
>;

export type LossAffectedRange = {
  readonly afterShortage: number;
  readonly beforeShortage: number;
  readonly demand: number;
  readonly firstDay: DateString | null;
  readonly lastDay: DateString | null;
};

export type LossWarning = {
  readonly affectedCount: number;
  readonly kind: (typeof LOSS_WARNING_KINDS)[number];
  readonly sku: string;
};

type LossImpactAnalysis = {
  readonly affectedHolds: readonly LossHold[];
  readonly affectedOrders: readonly LossAllocationRow[];
  readonly affectedRanges: readonly LossAffectedRange[];
  readonly afterSupply: number;
  readonly beforeSupply: number;
  readonly pastOrders: readonly LossAllocationRow[];
  readonly undatedOrders: readonly LossAllocationRow[];
  readonly warning: LossWarning | null;
};

type Span = Pick<LossAllocationRow, "firstDay" | "lastDay" | "quantity">;
type DemandInterval = Pick<
  LossAffectedRange,
  "demand" | "firstDay" | "lastDay"
>;
type DayDelta = { readonly day: DateString; readonly delta: number };

export const sumDeltas = sumByKey(
  (entry: DayDelta) => entry.day,
  (entry) => entry.delta,
);
export const maxDay = (a: DateString, b: DateString): DateString =>
  a > b ? a : b;
const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;

/** True for a reserved allocation whose booked window ended before `today`. */
export const isPastUnresolvedReservation = (
  row: Pick<LossAllocationRow, "lastDay" | "status">,
  today: DateString,
): boolean =>
  row.status === "reserved" && row.lastDay !== null && row.lastDay < today;

export const allocationSpan = (
  row: LossAllocationRow,
  today: DateString,
): Span => {
  if (row.firstDay === null || row.lastDay === null) {
    return { firstDay: null, lastDay: null, quantity: row.quantity };
  }
  const overdue = row.status === "checked_out" && row.lastDay < today;
  return {
    firstDay:
      row.status === "checked_out" ? today : maxDay(row.firstDay, today),
    lastDay: overdue ? null : row.lastDay,
    quantity: row.quantity,
  };
};

/** Clamp an open hold onto inclusive dates starting from `today`. */
export const liveHoldSpan = (
  hold: Pick<StockHold, "firstDay" | "lastDay" | "quantity">,
  today: DateString,
): {
  readonly firstDay: DateString;
  readonly lastDay: DateString;
  readonly quantity: number;
} | null =>
  hold.lastDay < today
    ? null
    : {
        firstDay: maxDay(hold.firstDay, today),
        lastDay: hold.lastDay,
        quantity: hold.quantity,
      };

export const spanDeltas = (span: Span): DayDelta[] => {
  if (span.firstDay === null) return [];
  const start = { day: span.firstDay, delta: span.quantity };
  // Adding a day to 9999-12-31 overflows YYYY-MM-DD and breaks text sorting.
  return span.lastDay === null || span.lastDay >= "9999-12-31"
    ? [start]
    : [start, { day: addDays(span.lastDay, 1), delta: -span.quantity }];
};

const overlaps = (span: Span, range: DemandInterval): boolean => {
  if (range.firstDay === null || span.firstDay === null) return true;
  if (range.lastDay !== null && span.firstDay > range.lastDay) return false;
  return span.lastDay === null || span.lastDay >= range.firstDay;
};

const unboundedQuantity = sumOf((s: Span) =>
  s.firstDay === null ? s.quantity : 0,
);

const sweepSpans = (spans: readonly Span[], today: DateString) => {
  const unbounded = unboundedQuantity(spans);
  const deltas = sumDeltas(spans.flatMap(spanDeltas));
  // Dropping zero-delta days guarantees each boundary changes demand,
  // so adjacent intervals never need merging.
  const days = [...deltas.entries()]
    .filter(([, delta]) => delta !== 0)
    .map(([day]) => day)
    .toSorted();
  if (days.length === 0) {
    return unbounded > 0
      ? [{ demand: unbounded, firstDay: null, lastDay: null }]
      : [];
  }
  const [firstDay] = firstOf(days, "Expected sweep day");
  const initial: DemandInterval[] =
    unbounded > 0 && firstDay > today
      ? [{ demand: unbounded, firstDay: today, lastDay: addDays(firstDay, -1) }]
      : [];
  const [getCurrent, setCurrent] = lazyRef(() => 0);
  const swept = days.flatMap((day, index): DemandInterval[] => {
    const current = getCurrent() + requiredMapValue(deltas, day);
    setCurrent(current);
    const demand = unbounded + current;
    const nextDay = days[index + 1];
    return demand > 0
      ? [
          {
            demand,
            firstDay: day,
            lastDay: nextDay ? addDays(nextDay, -1) : null,
          },
        ]
      : [];
  });
  return [...initial, ...swept];
};

const shortageRange = (
  interval: DemandInterval,
  beforeSupply: number,
  afterSupply: number,
): LossAffectedRange | null => {
  const beforeShortage = Math.max(0, interval.demand - beforeSupply);
  const afterShortage = Math.max(0, interval.demand - afterSupply);
  return afterShortage > beforeShortage
    ? { ...interval, afterShortage, beforeShortage }
    : null;
};

/** Strip sealed contact details before exposing rows in the review. */
const reviewedOrders = (rows: readonly LossAllocationRow[]) =>
  rows
    .map((r) => pick(r, ["firstDay", "id", "lastDay", "quantity", "status"]))
    .toSorted(byId);

const warningFor = (
  item: { readonly sku: string; readonly trackingMode: TrackingMode },
  upcomingCount: number,
  peakShortage: number,
): LossWarning | null => {
  const isUnit = item.trackingMode === UNIT_TRACKING_MODE;
  const affectedCount = isUnit ? upcomingCount : peakShortage;
  return affectedCount === 0
    ? null
    : {
        affectedCount,
        kind: isUnit ? "unit_future_reservations" : "bulk_future_shortage",
        sku: item.sku,
      };
};

/** Compute before/after loss impact from `today` onwards for one stock item. */
export const analyzeLossImpact = (input: {
  readonly holds: readonly LossHold[];
  readonly item: {
    readonly quantity: number;
    readonly sku: string;
    readonly trackingMode: TrackingMode;
  };
  readonly losingQuantity: number;
  readonly remainingActive: readonly LossAllocationRow[];
  readonly today: DateString;
}): LossImpactAnalysis => {
  const { item, losingQuantity, remainingActive, today } = input;
  const [past, current] = partition((r: LossAllocationRow) =>
    isPastUnresolvedReservation(r, today),
  )(remainingActive);
  const isUnit = item.trackingMode === UNIT_TRACKING_MODE;
  if (!isUnit && losingQuantity > item.quantity) {
    throw new Error(
      `Lost quantity ${losingQuantity} exceeds item quantity ${item.quantity}`,
    );
  }
  const beforeSupply = isUnit ? UNIT_QUANTITY : item.quantity;
  const afterSupply = isUnit ? 0 : item.quantity - losingQuantity;
  const orderEntries = current.map((item) => ({
    item,
    span: allocationSpan(item, today),
  }));
  const holdEntries = input.holds.flatMap((hold) => {
    const span = liveHoldSpan(hold, today);
    return span ? [{ item: hold, span }] : [];
  });
  const allSpans = [
    ...holdEntries.map((entry) => entry.span),
    ...orderEntries.map((entry) => entry.span),
  ];
  const affectedRanges = sweepSpans(allSpans, today)
    .map((i) => shortageRange(i, beforeSupply, afterSupply))
    .filter((entry): entry is LossAffectedRange => entry !== null);
  const hits = (span: Span) => affectedRanges.some((r) => overlaps(span, r));
  const affectedBy = <T>(
    entries: readonly { readonly item: T; readonly span: Span }[],
  ) => entries.filter((entry) => hits(entry.span)).map((entry) => entry.item);
  const affectedRows = affectedBy(orderEntries);
  const [undated, dated] = partition(
    (row: LossAllocationRow) => row.firstDay === null,
  )(affectedRows);
  const affectedHolds = affectedBy(holdEntries)
    .map((hold) =>
      pick(hold, ["firstDay", "id", "lastDay", "quantity", "revision"]),
    )
    .toSorted(byId);
  const upcomingReserved = affectedRows.filter(
    (row) => row.status === "reserved",
  ).length;
  const peakShortage = maxOf(affectedRanges, (r) => r.afterShortage) ?? 0;
  return {
    affectedHolds,
    affectedOrders: reviewedOrders(dated),
    affectedRanges,
    afterSupply,
    beforeSupply,
    pastOrders: reviewedOrders(past),
    undatedOrders: reviewedOrders(undated),
    warning: warningFor(
      item,
      upcomingReserved + affectedHolds.length,
      peakShortage,
    ),
  };
};

/** Bind the review to one allocation and to the exact claims at risk. */
export const lossPreviewMessage = (input: {
  readonly impact: LossImpactAnalysis;
  readonly itemId: number;
  readonly losingAllocationId: number;
  readonly losingQuantity: number;
  readonly losingRevision: number;
  readonly sku: string;
  readonly today: DateString;
}): string => JSON.stringify(input);

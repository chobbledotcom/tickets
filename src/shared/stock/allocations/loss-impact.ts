// effects: pure
/** Before/after shortage analysis and preview token generation for marking a
 *  checked-out stock allocation lost. Separates past unresolved reservations
 *  from upcoming demand (from site `today` onwards) while keeping overdue
 *  physical loans and undated holds in the calculation. */

import { pick } from "@std/collections/pick";
import { partition } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import {
  allocationOccupancySpans,
  type CustodyDemandInterval,
  type CustodySpan,
  sweepCustodyIntervalsFrom,
} from "#shared/stock/allocations/custody-calendar.ts";
import type { ActiveAllocationInterval } from "#shared/stock/allocations/rules.ts";
import type { StockAllocationWarning } from "#shared/stock/allocations/wire.ts";
import { holdIntervals, type StockHold } from "#shared/stock/holds.ts";
import {
  type TrackingMode,
  UNIT_QUANTITY,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** One active allocation row fed into loss-impact analysis. */
export type LossAllocationRow = ActiveAllocationInterval & {
  readonly id: number;
};

export type LossHold = Pick<
  StockHold,
  "firstDay" | "id" | "lastDay" | "quantity" | "revision" | "stockItemId"
>;

/** One contiguous upcoming range where marking stock lost creates or worsens
 *  a shortage relative to supply before the loss. */
export type LossAffectedRange = CustodyDemandInterval & {
  readonly afterShortage: number;
  readonly beforeShortage: number;
};

/** Complete before/after projection shared by mark-lost confirmation and commit. */
export type LossImpactAnalysis = {
  readonly affectedHolds: readonly LossHold[];
  readonly affectedOrders: readonly LossAllocationRow[];
  readonly affectedRanges: readonly LossAffectedRange[];
  readonly afterSupply: number;
  readonly beforeSupply: number;
  readonly pastOrders: readonly LossAllocationRow[];
  readonly undatedOrders: readonly LossAllocationRow[];
  readonly warning: StockAllocationWarning | null;
};

/** True for a reserved allocation whose booked window already ended on or before
 *  `today`. Kept separate from upcoming shortages rather than inflating them. */
export const isPastUnresolvedReservation = (
  row: Pick<ActiveAllocationInterval, "status" | "window">,
  today: DateString,
): boolean =>
  row.status === "reserved" &&
  row.window !== null &&
  row.window.endDay <= today;

const spanOverlapsBoundedRange = (
  span: CustodySpan,
  startDay: DateString,
  endDay: DateString | null,
  today: DateString,
): boolean => {
  if (span.kind === "unbounded") return true;
  const spanStart = span.startDay > today ? span.startDay : today;
  const spanEnd = span.kind === "from" ? null : span.endDay;
  if (spanEnd !== null && spanEnd <= startDay) return false;
  if (endDay !== null && spanStart >= endDay) return false;
  return true;
};

const rowOverlapsRange = (
  row: ActiveAllocationInterval,
  range: Pick<LossAffectedRange, "endDay" | "startDay">,
  today: DateString,
): boolean => {
  if (range.startDay === null) return true;
  const startDay = range.startDay;
  return allocationOccupancySpans(row, today).some((span) =>
    spanOverlapsBoundedRange(span, startDay, range.endDay, today),
  );
};

const canMergeRanges = (
  prev: LossAffectedRange,
  next: LossAffectedRange,
): boolean =>
  prev.endDay !== null &&
  prev.endDay === next.startDay &&
  prev.beforeShortage === next.beforeShortage &&
  prev.afterShortage === next.afterShortage &&
  prev.demand === next.demand;

const mergeAffectedRanges = (
  ranges: readonly LossAffectedRange[],
): readonly LossAffectedRange[] => {
  const starts = ranges
    .map((_, index) => index)
    .filter((index) => {
      if (index === 0) return true;
      const prev = requireValue(ranges[index - 1], "Expected previous range");
      const curr = requireValue(ranges[index], "Expected current range");
      return !canMergeRanges(prev, curr);
    });
  return starts.map((start, pos) => {
    const end = (starts[pos + 1] ?? ranges.length) - 1;
    const first = requireValue(ranges[start], "Expected run start range");
    const last = requireValue(ranges[end], "Expected run end range");
    return { ...first, endDay: last.endDay };
  });
};

const affectedRangeFor = (
  interval: CustodyDemandInterval,
  beforeSupply: number,
  afterSupply: number,
): LossAffectedRange | null => {
  const beforeShortage = Math.max(0, interval.demand - beforeSupply);
  const afterShortage = Math.max(0, interval.demand - afterSupply);
  return afterShortage > beforeShortage
    ? {
        afterShortage,
        beforeShortage,
        demand: interval.demand,
        endDay: interval.endDay,
        startDay: interval.startDay,
      }
    : null;
};

const warningForLoss = (
  item: { readonly sku: string; readonly trackingMode: TrackingMode },
  upcomingReservedCount: number,
  afterPeakShortage: number,
): StockAllocationWarning | null => {
  if (item.trackingMode === UNIT_TRACKING_MODE) {
    return upcomingReservedCount > 0
      ? {
          affectedCount: upcomingReservedCount,
          kind: "unit_future_reservations",
          sku: item.sku,
        }
      : null;
  }
  return afterPeakShortage > 0
    ? {
        affectedCount: afterPeakShortage,
        kind: "bulk_future_shortage",
        sku: item.sku,
      }
    : null;
};

const byId = (left: { id: number }, right: { id: number }) =>
  left.id - right.id;

/** The site query also reads sealed contact details. Keep them out of the review. */
const reviewedOrders = (rows: readonly LossAllocationRow[]) =>
  rows
    .map((row) => pick(row, ["id", "quantity", "status", "window"]))
    .toSorted(byId);

/** Compute before/after loss impact from `today` onwards for one stock item. */
export const analyzeAllocationLossImpact = (input: {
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
  const [pastUnresolved, currentOrFuture] = partition(
    (row: LossAllocationRow) => isPastUnresolvedReservation(row, today),
  )(remainingActive);
  const isUnit = item.trackingMode === UNIT_TRACKING_MODE;
  const beforeSupply = isUnit ? UNIT_QUANTITY : item.quantity;
  const afterSupply = isUnit ? 0 : Math.max(0, item.quantity - losingQuantity);
  const held: readonly ActiveAllocationInterval[] = holdIntervals(input.holds);
  const demand =
    held.length === 0 ? currentOrFuture : held.concat(currentOrFuture);
  const rawAffected = sweepCustodyIntervalsFrom(demand, today)
    .map((interval) => affectedRangeFor(interval, beforeSupply, afterSupply))
    .filter((entry): entry is LossAffectedRange => entry !== null);
  const affectedRanges = mergeAffectedRanges(rawAffected);
  const afterPeakShortage = affectedRanges.reduce(
    (max, range) => Math.max(max, range.afterShortage),
    0,
  );
  const affected = (row: ActiveAllocationInterval) =>
    affectedRanges.some((range) => rowOverlapsRange(row, range, today));
  const affectedRows = currentOrFuture.filter(affected);
  const [undated, dated] = partition(
    (row: LossAllocationRow) => row.window === null,
  )(affectedRows);
  const affectedHolds = input.holds
    .filter((_, index) =>
      affected(requireValue(held[index], "Missing hold interval")),
    )
    .map((hold) =>
      pick(hold, [
        "firstDay",
        "id",
        "lastDay",
        "quantity",
        "revision",
        "stockItemId",
      ]),
    )
    .toSorted(byId);
  const upcomingReservedCount = affectedRows.filter(
    (row) => row.status === "reserved",
  ).length;
  return {
    affectedHolds,
    affectedOrders: reviewedOrders(dated),
    affectedRanges,
    afterSupply,
    beforeSupply,
    pastOrders: reviewedOrders(pastUnresolved),
    undatedOrders: reviewedOrders(undated),
    warning: warningForLoss(
      item,
      upcomingReservedCount + affectedHolds.length,
      afterPeakShortage,
    ),
  };
};

type LossPreviewTokenInput = {
  readonly impact: LossImpactAnalysis;
  readonly itemId: number;
  readonly losingAllocationId: number;
  readonly losingQuantity: number;
  readonly losingRevision: number;
  readonly sku: string;
  readonly today: DateString;
};

/** Bind the review to one allocation and to the exact claims at risk. */
export const lossPreviewMessage = ({
  impact,
  itemId,
  losingAllocationId,
  losingQuantity,
  losingRevision,
  sku,
  today,
}: LossPreviewTokenInput): string =>
  JSON.stringify({
    impact,
    itemId,
    losingAllocationId,
    losingQuantity,
    losingRevision,
    sku,
    today,
  });

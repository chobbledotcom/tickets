// effects: pure
/** What staff can hand over together, not just what fits on the hire dates. */

import { mapNotNullish, unique } from "#fp";
import { itemAt } from "#shared/required-value.ts";
import {
  type CheckableStockItem,
  checkOutTransitionRefusal,
} from "#shared/stock/allocations/checks.ts";
import { extraCustodyCoversDay } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type ActiveAllocationInterval,
  type BookingWindow,
  windowCoversDay,
} from "#shared/stock/allocations/rules.ts";
import type { StockResourceKey } from "#shared/stock/forecast/demand.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type Claim = ActiveAllocationInterval & {
  readonly attendeeId: number;
  readonly id: number;
};

type Reservation = {
  readonly active: readonly Claim[];
  readonly holds: readonly ActiveAllocationInterval[];
  readonly id: number;
  readonly item: CheckableStockItem;
  readonly quantity: number;
  readonly sku: string;
  readonly stockItemId: number;
  readonly today: DateString;
  readonly window: BookingWindow;
};

type CheckoutBlocker = {
  readonly attendeeIds: readonly number[];
  readonly day: DateString;
  readonly reason: "claimed" | "out" | "unavailable";
  readonly sku: string;
};

const blockerForItem = (
  rows: readonly Reservation[],
): CheckoutBlocker | null => {
  const { active, holds, item, sku, today } = itemAt(
    rows,
    0,
    "Empty stock group",
  );
  const ids = new Set(rows.map((row) => row.id));
  const others = active.filter((row) => !ids.has(row.id));
  const result = checkOutTransitionRefusal({
    item,
    proposals: rows.map(({ quantity, window }) => ({
      quantity,
      status: "checked_out",
      window,
    })),
    remainingActive: holds.length === 0 ? others : [...others, ...holds],
    today,
  });
  if (result.ok) return null;
  const { error } = result;
  if (error.code === "item_unavailable") {
    return { attendeeIds: [], day: today, reason: "unavailable", sku };
  }
  const out = error.code === "item_checked_out";
  const day = "conflictDay" in error ? (error.conflictDay ?? today) : today;
  const conflicts = others.filter(({ status, window }) =>
    out
      ? status === "checked_out"
      : window === null ||
        windowCoversDay(window, day) ||
        (status === "checked_out" && extraCustodyCoversDay(window, today, day)),
  );
  return {
    attendeeIds: unique(conflicts.map((row) => row.attendeeId)),
    day,
    reason: out ? "out" : "claimed",
    sku,
  };
};

export const checkoutBlockers = (rows: readonly Reservation[]) => {
  const groups = Map.groupBy(rows, (row) => row.stockItemId);
  return mapNotNullish(blockerForItem)(groups.values());
};

export type LineHandover = {
  readonly blockers: readonly CheckoutBlocker[];
  readonly checkedOut: boolean;
  readonly outstanding: ReadonlyMap<StockResourceKey, number>;
  readonly overflowItemId: number | null;
  readonly refunded: boolean;
  readonly reservations: readonly Reservation[];
};

export type HandoverView = Pick<LineHandover, "blockers" | "reservations"> & {
  readonly status: "blocked" | "out" | "partial" | "ready" | null;
  readonly unassigned: boolean;
};

/** Two lines can each fit alone but need the same stock on an early checkout. */
export const checkoutFor = (lines: readonly LineHandover[]) => {
  const only = lines.length === 1 ? lines[0] : undefined;
  const reservations =
    only?.reservations ?? lines.flatMap((line) => line.reservations);
  const blockers = only?.blockers ?? checkoutBlockers(reservations);
  return { blockers, reservations };
};

export const handoverFor = (lines: readonly LineHandover[]): HandoverView => {
  const { blockers, reservations } = checkoutFor(lines);
  const unassigned = lines.some((line) => line.outstanding.size > 0);
  const out = lines.some((line) => line.checkedOut);
  const incomplete =
    unassigned || lines.some((line) => line.overflowItemId !== null);
  const blocked =
    incomplete || blockers.length > 0 || lines.some((line) => line.refunded);
  const status = (): HandoverView["status"] => {
    if (out) return reservations.length > 0 || incomplete ? "partial" : "out";
    if (blocked) return "blocked";
    return reservations.length > 0 ? "ready" : null;
  };
  return { blockers, reservations, status: status(), unassigned };
};

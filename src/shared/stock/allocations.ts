// effects: pure
/** Date-aware booking allocation windows, manual-hold predicates, sweep-line
 *  overlap checks, and shared refusal tables. */

import { sumOf } from "#fp";
import { addDays, zonedCalendarDay } from "#shared/dates.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import {
  type AllocationCreateStatus,
  isStockItemReserved,
  type StockAllocationStatus,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY } from "#shared/stock/primitives.ts";
import { STATUS_TRANSITION_FAILURE_STATUS } from "#shared/stock/status-machine.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";

/* jscpd:ignore-start -- static data, not code */
/** Simple stock allocation check refusal codes (no extra conflict payload). */
export const SIMPLE_ALLOCATION_CHECK_CODES = [
  "item_checked_out",
  "item_unavailable",
  "manual_hold",
  "quantity_unit",
] as const;

/** Simple stock allocation create-only refusal codes (no extra payload). */
export const SIMPLE_ALLOCATION_CREATE_CODES = [
  "booking_missing",
  "booking_no_quantity",
  "idempotency_conflict",
  "item_missing",
  "not_manual_hold",
] as const;

/** All reasons a single required kit accessory can block a kit allocation. */
export const ALLOCATION_BLOCKER_REASONS = [
  "date_conflict",
  "insufficient_quantity",
  ...SIMPLE_ALLOCATION_CHECK_CODES,
] as const;

/** HTTP status for each stock allocation refusal. */
export const STOCK_ALLOCATION_FAILURE_STATUS = {
  ...STATUS_TRANSITION_FAILURE_STATUS,
  booking_missing: 400,
  booking_no_quantity: 400,
  date_conflict: 409,
  idempotency_conflict: 409,
  insufficient_quantity: 409,
  item_checked_out: 409,
  item_missing: 400,
  item_unavailable: 409,
  kit_blocked: 409,
  kit_quantity_overflow: 409,
  manual_hold: 409,
  not_manual_hold: 409,
  not_yours: 403,
  order_changed: 409,
  quantity_unit: 400,
} as const;
/* jscpd:ignore-end */

/** Why a stock allocation write or transition writes nothing. */
export type StockAllocationFailure =
  keyof typeof STOCK_ALLOCATION_FAILURE_STATUS;

/** Half-open calendar-day window `[startDay, endDay)` of one customer booking
 *  line, or `null` for an undated standard listing (treated as unbounded). */
export type BookingWindow = {
  readonly endDay: DateString;
  readonly startDay: DateString;
} | null;

export type StockBookingDates = {
  readonly endAt: string | null;
  readonly listingDate: string | null;
  readonly startAt: string | null;
};

/** Derive the effective half-open calendar-day window of a booking line.
 *  Daily rows read `start_at` and `end_at`. Dated standard listings read one
 *  day from `listings.date` in the site timezone. Undated rows return `null`. */
export const bookingWindowOf = (
  input: StockBookingDates,
  timezone: string,
): BookingWindow => {
  if (input.startAt !== null && input.startAt !== "") {
    const startDay = parseDateStringOrThrow(
      input.startAt.slice(0, 10),
      "a stored booking start date",
    );
    const rawEnd =
      input.endAt !== null && input.endAt !== ""
        ? parseDateStringOrThrow(
            input.endAt.slice(0, 10),
            "a stored booking end date",
          )
        : null;
    const endDay =
      rawEnd !== null && rawEnd > startDay ? rawEnd : addDays(startDay, 1);
    return { endDay, startDay };
  }
  if (input.listingDate) {
    const day = zonedCalendarDay(input.listingDate, timezone);
    return { endDay: addDays(day, 1), startDay: day };
  }
  return null;
};

/** Whether two booking windows denote the exact same date range (or both undated). */
export const bookingWindowsEqual = (
  a: BookingWindow,
  b: BookingWindow,
): boolean =>
  a === null || b === null
    ? a === b
    : a.startDay === b.startDay && a.endDay === b.endDay;

/** Whether an item holds a manual reservation (reserved with no active orders). */
export const hasManualHold = (
  item: Pick<StockItemCoreFields, "status">,
  hasAnyActiveAllocation: boolean,
): boolean => isStockItemReserved(item) && !hasAnyActiveAllocation;

/** Whether an item holds a manual reservation given all its active claims. */
export const manualReservationOf = (
  item: Pick<StockItemCoreFields, "status">,
  active: readonly Pick<ActiveAllocationInterval, "status">[],
): boolean => hasManualHold(item, active.length > 0);

/** Whether two booking windows overlap. An undated window (`null`)
 *  conservatively overlaps every window. Adjacent half-open windows such as
 *  `[Sat, Sun)` and `[Sun, Mon)` do not overlap. */
export const windowsOverlap = (a: BookingWindow, b: BookingWindow): boolean => {
  if (a === null || b === null) return true;
  return a.startDay < b.endDay && a.endDay > b.startDay;
};

const datedWindowMatches =
  (pred: (w: NonNullable<BookingWindow>, day: DateString) => boolean) =>
  (window: BookingWindow, day: DateString): boolean =>
    window !== null && pred(window, day);

/** Whether a dated booking window covers calendar day `day`. */
export const windowCoversDay = datedWindowMatches(
  (window, day) => window.startDay <= day && day < window.endDay,
);

/** Whether a dated booking window ended on or before `day` (overdue return). */
export const isWindowOverdueOn = datedWindowMatches(
  (window, day) => window.endDay <= day,
);

/** Customer and booking-line identity shared by forecast and transfer views. */
export type BookingAttendeeIdentity = {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly listingAttendeeId: number;
  readonly listingName: string;
};

/** One active allocation interval on a stock item. */
export type ActiveAllocationInterval = {
  readonly quantity: number;
  readonly status: StockAllocationStatus;
  readonly window: BookingWindow;
};

type SweepEvent = {
  readonly day: DateString;
  readonly delta: number;
  /** 0 = end (processed first on boundary day), 1 = start. */
  readonly kind: 0 | 1;
};

const clampWindow = (
  window: NonNullable<BookingWindow>,
  target: BookingWindow,
): NonNullable<BookingWindow> =>
  target === null
    ? window
    : {
        endDay: window.endDay < target.endDay ? window.endDay : target.endDay,
        startDay:
          window.startDay > target.startDay ? window.startDay : target.startDay,
      };

export const windowStartDay = (window: BookingWindow): DateString | null =>
  window === null ? null : window.startDay;

/** Exact simultaneous peak quantity across active allocations whose windows
 *  overlap `target`. When `target` is `null`, computes the global peak across
 *  all dates (used when checking item quantity edits and undated bookings). */
export const peakOverlappingQuantity = (
  existing: readonly ActiveAllocationInterval[],
  target: BookingWindow,
): { readonly conflictDay: DateString | null; readonly peak: number } => {
  const overlapping = existing.filter((row) =>
    windowsOverlap(row.window, target),
  );
  const unboundedSum = sumOf((row: ActiveAllocationInterval) =>
    row.window === null ? row.quantity : 0,
  )(overlapping);
  const events = overlapping
    .flatMap((row): readonly SweepEvent[] => {
      if (row.window === null) return [];
      const clamped = clampWindow(row.window, target);
      return [
        { day: clamped.startDay, delta: row.quantity, kind: 1 },
        { day: clamped.endDay, delta: -row.quantity, kind: 0 },
      ];
    })
    .toSorted((a, b) =>
      a.day < b.day ? -1 : a.day > b.day ? 1 : a.kind - b.kind,
    );
  const sweep = events.reduce<{
    readonly conflictDay: DateString | null;
    readonly current: number;
    readonly peak: number;
  }>(
    (state, event) => {
      const current = state.current + event.delta;
      return current > state.peak
        ? { conflictDay: event.day, current, peak: current }
        : { conflictDay: state.conflictDay, current, peak: state.peak };
    },
    { conflictDay: null, current: 0, peak: 0 },
  );
  return {
    conflictDay:
      sweep.conflictDay !== null ? sweep.conflictDay : windowStartDay(target),
    peak: unboundedSum + sweep.peak,
  };
};

/** Total quantity currently physically checked out on one stock item. */
export const checkedOutQuantityOf = (
  allocations: readonly Pick<ActiveAllocationInterval, "quantity" | "status">[],
): number =>
  sumOf((row: Pick<ActiveAllocationInterval, "quantity" | "status">) =>
    row.status === "checked_out" ? row.quantity : 0,
  )(allocations);

export type AllocationCheckFailure =
  | { readonly code: (typeof SIMPLE_ALLOCATION_CHECK_CODES)[number] }
  | { readonly code: "date_conflict"; readonly conflictDay: DateString | null }
  | {
      readonly available: number;
      readonly code: "insufficient_quantity";
      readonly conflictDay: DateString | null;
      readonly requested: number;
    };

/** @unread-fields external-output: serialized by wireStockAllocationConflict. */
export type StockAllocationBlocker = {
  readonly available?: number | undefined;
  readonly conflictDay?: DateString | null | undefined;
  readonly itemId: number;
  readonly name: string;
  readonly reason: (typeof ALLOCATION_BLOCKER_REASONS)[number];
  readonly requested: number;
  readonly sku: string;
};

export type OrderChangeConflict = {
  readonly code: "order_changed";
  readonly currentDates: BookingWindow;
  readonly currentOrderQuantity: number;
  readonly expectedDates: BookingWindow;
  readonly expectedOrderQuantity: number;
};

/** Full refusal union returned when creating or transferring a stock allocation fails. */
export type AllocateStockError =
  | AllocationCheckFailure
  | OrderChangeConflict
  | { readonly code: "kit_quantity_overflow"; readonly itemId: number }
  | {
      readonly blockers: readonly StockAllocationBlocker[];
      readonly code: "kit_blocked";
    }
  | {
      readonly code: (typeof SIMPLE_ALLOCATION_CREATE_CODES)[number] | "stale";
    };

/** Core booking-item-quantity-status fields of one stock allocation. */
export type AllocationCoreFields<
  Status extends StockAllocationStatus = StockAllocationStatus,
> = {
  readonly listingAttendeeId: number;
  readonly quantity: number;
  readonly status: Status;
  readonly stockItemId: number;
};

/** Whether a previously committed allocation row matches an idempotent create
 *  replay request against the original creation status. */
export const allocationReplayMatches = (
  stored: Omit<AllocationCoreFields, "status"> & {
    readonly initialStatus: AllocationCreateStatus;
  },
  command: AllocationCoreFields<AllocationCreateStatus>,
): boolean =>
  stored.listingAttendeeId === command.listingAttendeeId &&
  stored.stockItemId === command.stockItemId &&
  stored.quantity === command.quantity &&
  stored.initialStatus === command.status;

/** Active allocation row joined with its booking and listing dates. */
export type AllocationDateRow = StockBookingDates &
  Pick<AllocationCoreFields, "quantity" | "status" | "stockItemId">;

/** Attach each row's effective half-open calendar window in `timezone`. */
export const withBookingWindows = <Row extends StockBookingDates>(
  rows: readonly Row[],
  timezone: string,
): readonly (Row & { readonly window: BookingWindow })[] =>
  rows.map((row) => ({ ...row, window: bookingWindowOf(row, timezone) }));

/** Group active allocation rows with booking dates by `stockItemId` and attach
 *  each row's effective half-open calendar window in `timezone`. */
export const groupAllocationsByItem = <Row extends AllocationDateRow>(
  rows: readonly Row[],
  timezone: string,
): ReadonlyMap<number, readonly (Row & { readonly window: BookingWindow })[]> =>
  Map.groupBy(withBookingWindows(rows, timezone), (row) => row.stockItemId);

/** Compact comma-separated SKU list for the delivery run sheet. */
export const formatRunSheetStockSkus = (
  items: readonly { readonly quantity: number; readonly sku: string }[],
): string =>
  items
    .map(({ quantity, sku }) =>
      quantity > UNIT_QUANTITY ? `${sku} ×${quantity}` : sku,
    )
    .join(", ");

// effects: pure
/** Date-aware booking allocation rules, sweep-line overlap checks, and kit
 *  allocation planning. */

import { sumOf } from "#fp";
import { sortedByString } from "#fp-strings";
import { addDays } from "#shared/dates.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type {
  StockItemCoreFields,
  StockKitLink,
} from "#shared/stock/calculators.ts";
import { requiredKitAccessories } from "#shared/stock/kit-rollup.ts";
import {
  type AllocationCreateStatus,
  isAllocationStatusReachable,
  isStockItemUsable,
  type StockAllocationStatus,
} from "#shared/stock/machines.ts";
import {
  quantityExceedsUnit,
  UNIT_QUANTITY,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import { utcToZoned } from "#shared/timezone.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";

/* jscpd:ignore-start -- static data, not code */
/** HTTP status for each stock allocation refusal. */
export const STOCK_ALLOCATION_FAILURE_STATUS = {
  booking_missing: 400,
  booking_no_quantity: 400,
  date_conflict: 409,
  idempotency_conflict: 409,
  insufficient_quantity: 409,
  item_checked_out: 409,
  item_missing: 400,
  item_unavailable: 409,
  kit_blocked: 409,
  not_yours: 403,
  notFound: 404,
  quantity_unit: 400,
  refused: 409,
  stale: 409,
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

/** Derive the effective half-open calendar-day window of a booking line.
 *  Daily rows read `start_at` and `end_at`. Dated standard listings read one
 *  day from `listings.date` in the site timezone. Undated rows return `null`. */
export const bookingWindowOf = (input: {
  readonly endAt: string | null;
  readonly listingDate: string;
  readonly startAt: string | null;
  readonly timezone: string;
}): BookingWindow => {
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
  if (input.listingDate !== "") {
    const day = parseDateStringOrThrow(
      utcToZoned(input.listingDate, input.timezone).toPlainDate().toString(),
      "a stored listing date",
    );
    return { endDay: addDays(day, 1), startDay: day };
  }
  return null;
};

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

const windowStartDay = (window: BookingWindow): DateString | null =>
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
  const events = sortedByString(
    (event: SweepEvent) => `${event.day}${event.kind}`,
  )(
    overlapping.flatMap((row): readonly SweepEvent[] => {
      if (row.window === null) return [];
      const clamped = clampWindow(row.window, target);
      return [
        { day: clamped.startDay, delta: row.quantity, kind: 1 },
        { day: clamped.endDay, delta: -row.quantity, kind: 0 },
      ];
    }),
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

/** Structured detail for an item-level allocation refusal. */
export type AllocationCheckFailure = {
  readonly available?: number | undefined;
  readonly code:
    | "date_conflict"
    | "insufficient_quantity"
    | "item_checked_out"
    | "item_unavailable"
    | "quantity_unit";
  readonly conflictDay?: DateString | null | undefined;
  readonly requested?: number | undefined;
};

const itemStatusAllowsCreate = (
  item: Pick<StockItemCoreFields, "status" | "trackingMode">,
  targetStatus: AllocationCreateStatus,
): boolean => {
  if (item.trackingMode !== UNIT_TRACKING_MODE) {
    return item.status === "available";
  }
  if (targetStatus === "checked_out") {
    return item.status === "available" || item.status === "reserved";
  }
  return isStockItemUsable(item);
};

const insufficientQuantityError = (
  item: StockItemCoreFields,
  used: number,
  requested: number,
  conflictDay: DateString | null,
): Result<void, AllocationCheckFailure> =>
  errorResult({
    available: Math.max(0, item.quantity - used),
    code: "insufficient_quantity",
    conflictDay,
    requested,
  });

/** Check whether `item` can accept a new allocation of `requestedQuantity`
 *  starting in `targetStatus` over `targetWindow`. */
export const checkNewAllocationForItem = (input: {
  readonly existingActive: readonly ActiveAllocationInterval[];
  readonly item: StockItemCoreFields;
  readonly requestedQuantity: number;
  readonly targetStatus: AllocationCreateStatus;
  readonly targetWindow: BookingWindow;
}): Result<void, AllocationCheckFailure> => {
  const {
    existingActive,
    item,
    requestedQuantity,
    targetStatus,
    targetWindow,
  } = input;
  if (quantityExceedsUnit(item.trackingMode, requestedQuantity)) {
    return errorResult({ code: "quantity_unit" });
  }
  if (!itemStatusAllowsCreate(item, targetStatus)) {
    return errorResult({ code: "item_unavailable" });
  }
  const isUnit = item.trackingMode === UNIT_TRACKING_MODE;
  if (targetStatus === "checked_out") {
    const checkedOut = checkedOutQuantityOf(existingActive);
    if (checkedOut + requestedQuantity > item.quantity) {
      return isUnit
        ? errorResult({ code: "item_checked_out" })
        : insufficientQuantityError(
            item,
            checkedOut,
            requestedQuantity,
            windowStartDay(targetWindow),
          );
    }
  }
  const { conflictDay, peak } = peakOverlappingQuantity(
    existingActive,
    targetWindow,
  );
  if (peak + requestedQuantity > item.quantity) {
    return isUnit
      ? errorResult({ code: "date_conflict", conflictDay })
      : insufficientQuantityError(item, peak, requestedQuantity, conflictDay);
  }
  return okResult(undefined);
};

/** Check whether an existing `reserved` allocation on `item` can physically
 *  enter `checked_out` right now. */
export const checkOutTransitionRefusal = (input: {
  readonly allocationQuantity: number;
  readonly existingActive: readonly ActiveAllocationInterval[];
  readonly item: Pick<
    StockItemCoreFields,
    "quantity" | "status" | "trackingMode"
  >;
}):
  | "insufficient_quantity"
  | "item_checked_out"
  | "item_unavailable"
  | null => {
  const { allocationQuantity, existingActive, item } = input;
  const isUnit = item.trackingMode === UNIT_TRACKING_MODE;
  if (isUnit) {
    if (item.status === "checked_out") return "item_checked_out";
    if (item.status !== "available" && item.status !== "reserved") {
      return "item_unavailable";
    }
  } else if (item.status !== "available") {
    return "item_unavailable";
  }
  const checkedOut = checkedOutQuantityOf(existingActive);
  if (checkedOut + allocationQuantity > item.quantity) {
    return isUnit ? "item_checked_out" : "insufficient_quantity";
  }
  return null;
};

/** Planned allocation target for one item (root or required kit accessory). */
export type PlannedAllocationItem = {
  readonly isAccessory: boolean;
  readonly itemId: number;
  readonly quantity: number;
};

/** Expand a root allocation request into the ordered list of items to allocate.
 *  When `includeKit` is true, appends all required kit DAG descendants with
 *  their cumulative required quantity multiplied by `quantity`. */
export const planAllocationItems = (input: {
  readonly includeKit: boolean;
  readonly kitLinks: readonly StockKitLink[];
  readonly quantity: number;
  readonly rootItemId: number;
}): PlannedAllocationItem[] => {
  const root: PlannedAllocationItem = {
    isAccessory: false,
    itemId: input.rootItemId,
    quantity: input.quantity,
  };
  if (!input.includeKit) return [root];
  const accessories = requiredKitAccessories(input.rootItemId, input.kitLinks);
  return [
    root,
    ...accessories.map(({ itemId, quantityRequired }) => ({
      isAccessory: true,
      itemId,
      quantity: quantityRequired * input.quantity,
    })),
  ];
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
 *  replay request. */
export const allocationReplayMatches = (
  stored: AllocationCoreFields,
  command: AllocationCoreFields<AllocationCreateStatus>,
): boolean =>
  stored.listingAttendeeId === command.listingAttendeeId &&
  stored.stockItemId === command.stockItemId &&
  stored.quantity === command.quantity &&
  isAllocationStatusReachable(command.status, stored.status);

/** Compact comma-separated SKU list for the delivery run sheet. */
export const formatRunSheetStockSkus = (
  items: readonly { readonly quantity: number; readonly sku: string }[],
): string =>
  items
    .map(({ quantity, sku }) =>
      quantity > UNIT_QUANTITY ? `${sku} ×${quantity}` : sku,
    )
    .join(", ");

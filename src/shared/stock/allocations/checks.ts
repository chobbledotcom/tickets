// effects: pure
/** Pure availability, manual-hold transfer, checkout, and kit-planning checks
 *  for stock allocations. */

import { sumOf } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { findAllocationCapacityConflict } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type ActiveAllocationInterval,
  type AllocationCheckFailure,
  type BookingWindow,
  bookingWindowsEqual,
  checkedOutQuantityOf,
  type OrderChangeConflict,
  type StockAllocationBlocker,
  windowStartDay,
} from "#shared/stock/allocations/rules.ts";
import type {
  StockItemCoreFields,
  StockKitLink,
} from "#shared/stock/calculators.ts";
import {
  requiredKitAccessories,
  safeKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import {
  type AllocationCreateStatus,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import {
  quantityExceedsUnit,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import { revisionIsStale } from "#shared/stock/revision.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const insufficientQuantityError = (
  item: Pick<StockItemCoreFields, "quantity">,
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

export type CheckableStockItem = Pick<
  StockItemCoreFields,
  "quantity" | "status" | "trackingMode"
>;

const checkPhysicalCheckout = (
  item: CheckableStockItem,
  remainingActive: readonly Pick<
    ActiveAllocationInterval,
    "quantity" | "status"
  >[],
  requestedQuantity: number,
  fallbackDay: DateString | null,
): Result<void, AllocationCheckFailure> => {
  const isUnit = item.trackingMode === UNIT_TRACKING_MODE;
  if (isUnit && item.status === "checked_out") {
    return errorResult({ code: "item_checked_out" });
  }
  if (!isStockItemUsable(item)) {
    return errorResult({ code: "item_unavailable" });
  }
  const checkedOut = checkedOutQuantityOf(remainingActive);
  if (checkedOut + requestedQuantity > item.quantity) {
    return isUnit
      ? errorResult({ code: "item_checked_out" })
      : insufficientQuantityError(
          item,
          checkedOut,
          requestedQuantity,
          fallbackDay,
        );
  }
  return okResult(undefined);
};

type CalendarCheckBase = {
  readonly item: CheckableStockItem;
  readonly proposals: readonly ActiveAllocationInterval[];
  readonly today: DateString;
};

const checkCalendarCapacity = (
  input: CalendarCheckBase & {
    readonly existing: readonly ActiveAllocationInterval[];
  },
): Result<void, AllocationCheckFailure> => {
  const conflict = findAllocationCapacityConflict({
    capacity: input.item.quantity,
    existing: input.existing,
    proposals: input.proposals,
    today: input.today,
  });
  if (conflict === null) return okResult(undefined);
  return input.item.trackingMode === UNIT_TRACKING_MODE
    ? errorResult({ code: "date_conflict", conflictDay: conflict.conflictDay })
    : insufficientQuantityError(
        input.item,
        conflict.existingUsed,
        conflict.proposalRequested,
        conflict.conflictDay,
      );
};

const earliestProposalDay = (
  proposals: readonly ActiveAllocationInterval[],
): DateString | null =>
  proposals
    .map((row) => windowStartDay(row.window))
    .filter((day): day is DateString => day !== null)
    .toSorted()[0] ?? null;

/** Check whether one or more existing `reserved` allocations on `item` can
 *  physically enter `checked_out` together on site date `today`. */
export const checkOutTransitionRefusal = (
  input: CalendarCheckBase & {
    readonly remainingActive: readonly ActiveAllocationInterval[];
  },
): Result<void, AllocationCheckFailure> => {
  const totalQuantity = sumOf((row: ActiveAllocationInterval) => row.quantity)(
    input.proposals,
  );
  const physical = checkPhysicalCheckout(
    input.item,
    input.remainingActive,
    totalQuantity,
    earliestProposalDay(input.proposals),
  );
  if (!physical.ok) return physical;
  return checkCalendarCapacity({
    existing: input.remainingActive,
    item: input.item,
    proposals: input.proposals,
    today: input.today,
  });
};

type AllocationCheckBase<Item extends CheckableStockItem = CheckableStockItem> =
  {
    readonly item: Item;
    readonly manualHold: boolean;
    readonly requestedQuantity: number;
    readonly targetWindow: BookingWindow;
  };

const withUnitQuantityCheck =
  <Input extends AllocationCheckBase, Err>(
    check: (input: Input) => Result<void, Err>,
  ) =>
  (input: Input): Result<void, AllocationCheckFailure | Err> =>
    quantityExceedsUnit(input.item.trackingMode, input.requestedQuantity)
      ? errorResult({ code: "quantity_unit" })
      : check(input);

/** Check whether `item` can accept a new allocation of `requestedQuantity`
 *  starting in `targetStatus` over `targetWindow` on site date `today`. */
export const checkNewAllocationForItem = withUnitQuantityCheck<
  AllocationCheckBase & {
    readonly existingActive: readonly ActiveAllocationInterval[];
    readonly targetStatus: AllocationCreateStatus;
    readonly today: DateString;
  },
  AllocationCheckFailure
>((input) => {
  if (input.manualHold) return errorResult({ code: "manual_hold" });
  const proposal: ActiveAllocationInterval = {
    quantity: input.requestedQuantity,
    status: input.targetStatus,
    window: input.targetWindow,
  };
  if (input.targetStatus === "checked_out") {
    return checkOutTransitionRefusal({
      item: input.item,
      proposals: [proposal],
      remainingActive: input.existingActive,
      today: input.today,
    });
  }
  if (
    input.item.status === "checked_out" &&
    !input.existingActive.some((row) => row.status === "checked_out")
  ) {
    return errorResult({ code: "item_checked_out" });
  }
  if (!isStockItemUsable(input.item)) {
    return errorResult({ code: "item_unavailable" });
  }
  return checkCalendarCapacity({
    existing: input.existingActive,
    item: input.item,
    proposals: [proposal],
    today: input.today,
  });
});

/** Check whether `item` can atomically transfer its manual hold to an order. */
export const checkTransferHoldForItem = withUnitQuantityCheck<
  AllocationCheckBase<StockItemCoreFields & { readonly revision: number }> & {
    readonly expectedRevision: number;
  },
  AllocationCheckFailure | { readonly code: "not_manual_hold" | "stale" }
>((input) => {
  if (revisionIsStale(input.item, input.expectedRevision)) {
    return errorResult({ code: "stale" });
  }
  if (!input.manualHold) return errorResult({ code: "not_manual_hold" });
  return input.requestedQuantity > input.item.quantity
    ? insufficientQuantityError(
        input.item,
        0,
        input.requestedQuantity,
        windowStartDay(input.targetWindow),
      )
    : okResult(undefined);
});

/** Planned allocation target for one item (root or required kit accessory). */
export type PlannedAllocationItem = {
  readonly isAccessory: boolean;
  readonly itemId: number;
  readonly quantity: number;
};

/** The root comes first. Each required accessory takes its share per root. */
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
  const accessories = requiredKitAccessories(input.kitLinks)(input.rootItemId);
  return [
    root,
    ...accessories.map(({ itemId, quantityRequired }) => ({
      isAccessory: true,
      itemId,
      quantity: safeKitQuantity(
        quantityRequired * input.quantity,
        input.rootItemId,
      ),
    })),
  ];
};

/** Build a kit-blocker payload from one refused accessory availability check. */
export const accessoryBlocker = (
  item: {
    readonly id: number;
    readonly name: string;
    readonly sku: string;
  },
  requested: number,
  failure: AllocationCheckFailure,
): StockAllocationBlocker => ({
  ...("available" in failure ? { available: failure.available } : {}),
  ...("conflictDay" in failure ? { conflictDay: failure.conflictDay } : {}),
  itemId: item.id,
  name: item.name,
  reason: failure.code,
  requested,
  sku: item.sku,
});

/** Compare live booking dates and quantity against reviewed transfer facts. */
export const orderChangeConflictOrNull = (
  expected: {
    readonly expectedDates: BookingWindow;
    readonly expectedOrderQuantity: number;
  },
  currentDates: BookingWindow,
  currentOrderQuantity: number,
): OrderChangeConflict | null =>
  !bookingWindowsEqual(currentDates, expected.expectedDates) ||
  currentOrderQuantity !== expected.expectedOrderQuantity
    ? {
        code: "order_changed",
        currentDates,
        currentOrderQuantity,
        expectedDates: expected.expectedDates,
        expectedOrderQuantity: expected.expectedOrderQuantity,
      }
    : null;

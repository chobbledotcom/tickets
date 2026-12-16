// effects: pure
/** Pure availability, manual-hold transfer, checkout, and kit-planning checks
 *  for stock allocations. */

import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  type ActiveAllocationInterval,
  type AllocationCheckFailure,
  type BookingWindow,
  bookingWindowsEqual,
  checkedOutQuantityOf,
  type OrderChangeConflict,
  peakOverlappingQuantity,
  type StockAllocationBlocker,
  windowStartDay,
} from "#shared/stock/allocations.ts";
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

/** Check whether an existing `reserved` allocation on `item` can physically
 *  enter `checked_out` right now. */
export const checkOutTransitionRefusal = (input: {
  readonly allocationQuantity: number;
  readonly existingActive: readonly Pick<
    ActiveAllocationInterval,
    "quantity" | "status"
  >[];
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
  if (isUnit && item.status === "checked_out") return "item_checked_out";
  if (!isStockItemUsable(item)) return "item_unavailable";
  const checkedOut = checkedOutQuantityOf(existingActive);
  if (checkedOut + allocationQuantity > item.quantity) {
    return isUnit ? "item_checked_out" : "insufficient_quantity";
  }
  return null;
};

const checkItemAvailability = (
  item: StockItemCoreFields,
  existingActive: readonly ActiveAllocationInterval[],
  requestedQuantity: number,
  targetStatus: AllocationCreateStatus,
  targetWindow: BookingWindow,
): Result<void, AllocationCheckFailure> => {
  if (targetStatus === "checked_out") {
    const refusal = checkOutTransitionRefusal({
      allocationQuantity: requestedQuantity,
      existingActive,
      item,
    });
    if (refusal === "insufficient_quantity") {
      return insufficientQuantityError(
        item,
        checkedOutQuantityOf(existingActive),
        requestedQuantity,
        windowStartDay(targetWindow),
      );
    }
    if (refusal !== null) return errorResult({ code: refusal });
    return okResult(undefined);
  }
  return isStockItemUsable(item)
    ? okResult(undefined)
    : errorResult({ code: "item_unavailable" });
};

type AllocationCheckBase<
  Item extends StockItemCoreFields = StockItemCoreFields,
> = {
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
 *  starting in `targetStatus` over `targetWindow`. */
export const checkNewAllocationForItem = withUnitQuantityCheck<
  AllocationCheckBase & {
    readonly existingActive: readonly ActiveAllocationInterval[];
    readonly targetStatus: AllocationCreateStatus;
  },
  AllocationCheckFailure
>((input) => {
  if (input.manualHold) return errorResult({ code: "manual_hold" });
  const availability = checkItemAvailability(
    input.item,
    input.existingActive,
    input.requestedQuantity,
    input.targetStatus,
    input.targetWindow,
  );
  if (!availability.ok) return availability;
  const { conflictDay, peak } = peakOverlappingQuantity(
    input.existingActive,
    input.targetWindow,
  );
  if (peak + input.requestedQuantity > input.item.quantity) {
    return input.item.trackingMode === UNIT_TRACKING_MODE
      ? errorResult({ code: "date_conflict", conflictDay })
      : insufficientQuantityError(
          input.item,
          peak,
          input.requestedQuantity,
          conflictDay,
        );
  }
  return okResult(undefined);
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

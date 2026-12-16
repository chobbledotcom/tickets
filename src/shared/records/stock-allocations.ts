/** Stock allocation messages for admin pages, run sheets, and the API. */

import { compact } from "#fp";
import { t } from "#i18n";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { stockRefusals } from "#shared/records/stock-refusals.ts";
import { formatReturnLocationOverloads } from "#shared/records/stock-return-overload.ts";
import type { ReturnLocationOverload } from "#shared/stock/allocations/return-overload.ts";
import {
  type AllocateStockError,
  type BookingWindow,
  STOCK_ALLOCATION_FAILURE_STATUS,
  type StockAllocationFailure,
} from "#shared/stock/allocations/rules.ts";
import type { StockAllocationWarning } from "#shared/stock/allocations/wire.ts";

/** Base refusal messages and HTTP statuses for stock allocation commands. */
export const stockAllocationRefusals = stockRefusals<StockAllocationFailure>(
  "stock.allocation.error",
  STOCK_ALLOCATION_FAILURE_STATUS,
);

const reviewedDatesLabel = (window: BookingWindow): string =>
  window === null
    ? t("stock.allocation.undated")
    : formatDateRangeLabel(window.startDay, window.endDay);

/** @unread-fields external-output: serialized by wireStockAllocationConflict. */
export type ReturnDestinationConflict = {
  readonly code: "return_destination_changed";
  readonly currentLocationId: number;
  readonly currentLocationPath: string;
  readonly expectedLocationId: number;
  readonly sku: string;
};

/** Format a refusal message for an allocate or transition error. */
export const formatAllocateError = (
  error:
    | AllocateStockError
    | ReturnDestinationConflict
    | {
        readonly code: Exclude<
          StockAllocationFailure,
          AllocateStockError["code"] | "return_destination_changed"
        >;
      },
): string => {
  if (error.code === "return_destination_changed") {
    return t("stock.allocation.error.return_destination_changed_detail", {
      path: error.currentLocationPath,
      sku: error.sku,
    });
  }
  if (error.code === "kit_quantity_overflow") {
    return t("stock.allocation.error.kit_quantity_overflow", {
      id: error.itemId,
    });
  }
  if (error.code === "kit_blocked") {
    const skus = error.blockers.map((b) => b.sku).join(", ");
    return t("stock.allocation.error.kit_blocked_detail", { skus });
  }
  if (error.code === "order_changed") {
    return t("stock.allocation.error.order_changed_detail", {
      currentDates: reviewedDatesLabel(error.currentDates),
      currentQuantity: error.currentOrderQuantity,
      expectedDates: reviewedDatesLabel(error.expectedDates),
      expectedQuantity: error.expectedOrderQuantity,
    });
  }
  if (error.code === "insufficient_quantity") {
    const { available, conflictDay, requested } = error;
    return conflictDay
      ? t("stock.allocation.error.insufficient_quantity_day", {
          available,
          day: conflictDay,
          requested,
        })
      : t("stock.allocation.error.insufficient_quantity_detail", {
          available,
          requested,
        });
  }
  if (error.code === "date_conflict" && error.conflictDay) {
    return t("stock.allocation.error.date_conflict_day", {
      day: error.conflictDay,
    });
  }
  return stockAllocationRefusals.message(error.code);
};

export const formatAllocationWarnings = (
  warnings: readonly StockAllocationWarning[],
  locationOverloads: readonly ReturnLocationOverload[] = [],
): string =>
  compact([
    ...warnings.map(({ affectedCount, kind, sku }) =>
      t(`stock.allocation.warning.${kind}`, { count: affectedCount, sku }),
    ),
    locationOverloads.length > 0
      ? formatReturnLocationOverloads(locationOverloads)
      : null,
  ]).join(" ");

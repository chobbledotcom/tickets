/** Refusal messages and warning formatting for stock allocations across admin
 *  pages, the delivery run sheet, and the JSON API. */

import type { AllocateStockError } from "#db/stock/allocations.ts";
import { t } from "#i18n";
import { stockRefusals } from "#shared/records/stock-refusals.ts";
import type { StockAllocationWarning } from "#shared/stock/allocation-wire.ts";
import {
  STOCK_ALLOCATION_FAILURE_STATUS,
  type StockAllocationFailure,
} from "#shared/stock/allocations.ts";

/** Base refusal messages and HTTP statuses for stock allocation commands. */
export const stockAllocationRefusals = stockRefusals<StockAllocationFailure>(
  "stock.allocation.error",
  STOCK_ALLOCATION_FAILURE_STATUS,
);

/** Format a detailed human-readable refusal message for an allocate error. */
export const formatAllocateError = (error: AllocateStockError): string => {
  if (error.code === "kit_blocked" && error.blockers) {
    const skus = error.blockers.map((b) => b.sku).join(", ");
    return t("stock.allocation.error.kit_blocked_detail", { skus });
  }
  if (
    error.code === "insufficient_quantity" &&
    error.available !== undefined &&
    error.requested !== undefined
  ) {
    return error.conflictDay
      ? t("stock.allocation.error.insufficient_quantity_day", {
          available: error.available,
          day: error.conflictDay,
          requested: error.requested,
        })
      : t("stock.allocation.error.insufficient_quantity_detail", {
          available: error.available,
          requested: error.requested,
        });
  }
  if (error.code === "date_conflict" && error.conflictDay) {
    return t("stock.allocation.error.date_conflict_day", {
      day: error.conflictDay,
    });
  }
  return stockAllocationRefusals.message(error.code);
};

/** Format non-blocking loss warnings into one flash suffix (empty when none). */
export const formatAllocationWarnings = (
  warnings: readonly StockAllocationWarning[],
): string =>
  warnings
    .map((warning) =>
      warning.kind === "unit_future_reservations"
        ? t("stock.allocation.warning.unit_future_reservations", {
            count: warning.affected_count,
            sku: warning.sku,
          })
        : t("stock.allocation.warning.bulk_future_shortage", {
            count: warning.affected_count,
            sku: warning.sku,
          }),
    )
    .join(" ");

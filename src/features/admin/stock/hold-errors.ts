import type { StockHoldError } from "#db/stock/holds.ts";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";

export const holdFailureStatus = {
  hold_invalid: 400,
  hold_unavailable: 409,
  idempotency_conflict: 409,
  item_missing: 400,
  stale: 409,
  warehouse_disabled: 403,
} as const satisfies Record<StockHoldError["code"], number>;

const messages = {
  hold_invalid: "stock.hold.error.invalid",
  idempotency_conflict: "stock.hold.error.key",
  item_missing: "stock.allocation.error.item_missing",
  stale: "stock.hold.error.stale",
  warehouse_disabled: "stock.allocation.error.warehouse_disabled",
};

export const holdFailureMessage = (failure: StockHoldError): string => {
  if (failure.code === "hold_unavailable") {
    return t("stock.hold.error.unavailable", {
      available: failure.available,
      day: formatDateLabel(failure.conflictDay),
    });
  }
  return t(messages[failure.code]);
};

// effects: pure
/** A hold sets stock aside without a change of physical location or custody. */
import * as v from "valibot";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/* jscpd:ignore-start -- static data, not code */
export const StockHoldOutcomeSchema = v.picklist(["open", "released"]);
export const StockHoldErrorSchema = v.picklist([
  "hold_invalid",
  "hold_missing",
  "hold_unavailable",
  "idempotency_conflict",
  "item_missing",
  "stale",
  "warehouse_disabled",
]);
/* jscpd:ignore-end */
export type StockHoldError = v.InferOutput<typeof StockHoldErrorSchema>;

export type StockHold = {
  readonly id: number;
  readonly stockItemId: number;
  readonly heldFor: string;
  readonly quantity: number;
  readonly firstDay: DateString;
  readonly lastDay: DateString;
  readonly revision: number;
  readonly outcome: v.InferOutput<typeof StockHoldOutcomeSchema>;
};

export const holdState = (
  hold: Pick<StockHold, "lastDay" | "outcome">,
  today: DateString,
) =>
  hold.outcome === "open" && hold.lastDay < today ? "expired" : hold.outcome;

export const canPlaceHold = (item: {
  status: StockItemStatus;
  quantity: number;
}): boolean => item.status === "available" && item.quantity > 0;

/** A hold must not hide damage, loss or repair. */
export const effectiveStockStatus = <Status extends string>(
  status: Status,
  held: boolean,
): Status | "reserved" =>
  held && status === "available" ? "reserved" : status;

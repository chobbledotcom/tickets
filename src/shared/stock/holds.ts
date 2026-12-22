// effects: pure
/** A hold sets stock aside without a change of physical location or custody. */
import * as v from "valibot";
import { sumOf } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/* jscpd:ignore-start -- static data, not code */
export const StockHoldOutcomeSchema = v.picklist([
  "open",
  "released",
  "transferred",
]);
export const StockHoldRefusalSchema = v.picklist([
  "hold_invalid",
  "hold_missing",
  "idempotency_conflict",
  "item_missing",
  "stale",
  "warehouse_disabled",
]);
/* jscpd:ignore-end */
export type StockHoldFailure =
  | v.InferOutput<typeof StockHoldRefusalSchema>
  | {
      readonly code: "hold_unavailable";
      readonly available: number;
      readonly conflictDay: DateString;
    };
export type StockHoldError =
  | v.InferOutput<typeof StockHoldRefusalSchema>
  | "hold_unavailable";

export const holdRefusal = (failure: StockHoldFailure) =>
  typeof failure === "string" ? { code: failure } : failure;

export type StockHold = {
  readonly id: number;
  readonly stockItemId: number;
  readonly heldFor: string;
  readonly quantity: number;
  readonly firstDay: DateString;
  readonly lastDay: DateString;
  readonly revision: number;
  readonly outcome: v.InferOutput<typeof StockHoldOutcomeSchema>;
  readonly allocationId: number | null;
};

export const holdState = (
  hold: Pick<StockHold, "lastDay" | "outcome">,
  today: DateString,
) =>
  hold.outcome === "open" && hold.lastDay < today ? "expired" : hold.outcome;

type Supply = { readonly status: StockItemStatus; readonly quantity: number };

export const freeStockQuantity = (item: Supply, held: number) =>
  item.status === "available" || item.status === "reserved"
    ? Math.max(0, item.quantity - held)
    : 0;

/** A database sum can be a bigint. The item quantity bounds the total. */
export type HeldStock = Pick<StockHold, "stockItemId"> & {
  readonly quantity: number | bigint;
};

export const holdQuantity = (hold: HeldStock) => Number(hold.quantity);
export const heldUnits = sumOf(holdQuantity);

export type StockPeak = {
  readonly day: DateString;
  readonly quantity: number | bigint;
};

export type HoldReview = {
  readonly available: number;
  readonly conflictDay: DateString;
  readonly firstDay: DateString;
};

export type HoldRequest = {
  readonly stockItemId: number;
  readonly revision: number;
  readonly heldFor: string;
  readonly lastDay: string;
  readonly quantity: number;
};

export const checkStockHold = (
  request: HoldRequest,
  item: Supply & { readonly revision: number },
  firstDay: DateString,
  peak: StockPeak,
): Result<HoldReview, StockHoldFailure> => {
  if (item.revision !== request.revision) return errorResult("stale");
  if (request.lastDay < firstDay) return errorResult("hold_invalid");
  const available = freeStockQuantity(item, Number(peak.quantity));
  const conflictDay = freeStockQuantity(item, 0) ? peak.day : firstDay;
  if (request.quantity > available) {
    return errorResult({
      available,
      code: "hold_unavailable",
      conflictDay,
    } as const);
  }
  return okResult({ available, conflictDay, firstDay });
};

/** A hold must not hide damage, loss or repair. */
export const effectiveStockStatus = <Status extends string>(
  status: Status,
  held: boolean,
): Status | "reserved" =>
  held && status === "available" ? "reserved" : status;

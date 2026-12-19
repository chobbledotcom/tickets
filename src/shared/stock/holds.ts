// effects: pure
/** A hold sets stock aside without a change of physical location or custody. */
import * as v from "valibot";
import { sumOf } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/* jscpd:ignore-start -- static data, not code */
export const StockHoldOutcomeSchema = v.picklist(["open", "released"]);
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
};

export const holdState = (
  hold: Pick<StockHold, "lastDay" | "outcome">,
  today: DateString,
) =>
  hold.outcome === "open" && hold.lastDay < today ? "expired" : hold.outcome;

type Supply = { readonly status: StockItemStatus; readonly quantity: number };

export const freeStockQuantity = (item: Supply, held: number) =>
  item.status === "available" || item.status === "reserved"
    ? item.quantity - held
    : 0;

/** A database sum can be a bigint. The item quantity bounds the total. */
export type HeldStock = Pick<StockHold, "stockItemId"> & {
  readonly quantity: number | bigint;
};

export const holdQuantity = (hold: HeldStock) => Number(hold.quantity);
const heldUnits = sumOf(holdQuantity);

/** Every hold starts on the site day of its claim. From today the live
 * total can only fall, so today is the first day with the least free stock. */
export const holdAvailability = (
  item: Supply,
  live: readonly HeldStock[],
  today: DateString,
) => {
  const held = heldUnits(live);
  return { available: freeStockQuantity(item, held), conflictDay: today, held };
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
  live: readonly HeldStock[],
  today: DateString,
): Result<ReturnType<typeof holdAvailability>, StockHoldFailure> => {
  if (item.revision !== request.revision) return errorResult("stale");
  if (request.lastDay < today) return errorResult("hold_invalid");
  const supply = holdAvailability(item, live, today);
  if (request.quantity > supply.available) {
    const { available, conflictDay } = supply;
    return errorResult({
      available,
      code: "hold_unavailable",
      conflictDay,
    } as const);
  }
  return okResult(supply);
};

/** A hold must not hide damage, loss or repair. */
export const effectiveStockStatus = <Status extends string>(
  status: Status,
  held: boolean,
): Status | "reserved" =>
  held && status === "available" ? "reserved" : status;

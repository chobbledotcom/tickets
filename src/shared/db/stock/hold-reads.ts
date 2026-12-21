// effects: pure
import {
  atLeast,
  equal,
  given,
  idAmong,
  literal,
  orZero,
  type SelectedIds,
  sum,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import type { RowsStatement } from "#db/sql.ts";
import type { StockHold } from "#shared/stock/holds.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const HOLD_COLUMNS = [
  "id",
  "stockItemId",
  "revision",
  "quantity",
  "firstDay",
  "lastDay",
  "heldFor",
  "outcome",
  "allocationId",
] as const;

/** The last day is inclusive. The partial index names the same open outcome. */
export const liveHoldRows = (today: DateString, itemIds?: SelectedIds) =>
  from(tables.stock_holds).where((row) => [
    equal(row.outcome, literal("open")),
    atLeast(row.lastDay, today),
    given(itemIds, (ids) => idAmong(row.stockItemId, ids)),
  ]);

export const heldUnits = (hold: Node<"stock_holds">) =>
  orZero(sum(hold.quantity));

export const activeHoldsQuery = (...args: Parameters<typeof liveHoldRows>) =>
  liveHoldRows(...args)
    .groupBy((hold) => [hold.stockItemId])
    .select((hold) => ({
      quantity: heldUnits(hold),
      stockItemId: hold.stockItemId,
    }));

export const liveHoldsQuery = (
  today: DateString,
  itemIds: readonly number[],
): RowsStatement<StockHold> =>
  liveHoldRows(today, itemIds).pick(...HOLD_COLUMNS);

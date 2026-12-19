// effects: pure
/** Only the item and transfer pages need the recipient. */
import {
  among,
  atLeast,
  equal,
  given,
  inStatement,
  literal,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { quantityByStockItem } from "#db/stock/quantity-totals.ts";
import type { HoldInterval, StockHold } from "#shared/stock/holds.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const CLAIM_COLUMNS = [
  "id",
  "stockItemId",
  "revision",
  "quantity",
  "firstDay",
  "lastDay",
] as const;

export const HOLD_COLUMNS = [
  ...CLAIM_COLUMNS,
  "heldFor",
  "outcome",
  "allocationId",
] as const;

/** The last day is inclusive. The partial index names the same open outcome. */
export const liveHoldRows = (
  today: DateString,
  itemIds?: SqlStatement | readonly number[],
) =>
  from(tables.stock_holds).where((row) => [
    equal(row.outcome, literal("open")),
    atLeast(row.lastDay, today),
    given(itemIds, (ids) =>
      "sql" in ids
        ? inStatement(row.stockItemId, ids)
        : among(row.stockItemId, ids),
    ),
  ]);

/** Total live held quantity for each named item. */
export const activeHoldsQuery = (...args: Parameters<typeof liveHoldRows>) =>
  quantityByStockItem(liveHoldRows(...args));

/** Each live hold with its dates, for date-aware capacity checks. */
export const activeHoldRowsQuery = (
  today: DateString,
  itemIds?: SqlStatement | readonly number[],
): RowsStatement<HoldInterval & Pick<StockHold, "id" | "revision">> =>
  liveHoldRows(today, itemIds).pick(...CLAIM_COLUMNS);

export const liveHoldsQuery = (
  today: DateString,
  itemIds: readonly number[],
): RowsStatement<StockHold> =>
  liveHoldRows(today, itemIds)
    .sortedBy("lastDay", "id")
    .pick(...HOLD_COLUMNS);

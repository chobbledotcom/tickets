import {
  type Counted,
  inStatement,
  orZero,
  sum,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";

export const SCANNER_ITEM_COLUMNS = [
  "id",
  "locationId",
  "name",
  "quantity",
  "revision",
  "sku",
  "status",
  "trackingMode",
] as const;

type CheckedOutQuantityRow = {
  readonly quantity: Counted;
  readonly stockItemId: number;
};

/** A reservation does not take stock out of a location. */
export const checkedOutQuantitiesQuery = (
  itemIds?: SqlStatement,
): RowsStatement<CheckedOutQuantityRow> =>
  from(tables.stock_allocations)
    .where({ status: "checked_out" })
    .where(
      (row) => itemIds === undefined || inStatement(row.stockItemId, itemIds),
    )
    .groupBy((alloc) => [alloc.stockItemId])
    .select((alloc) => ({
      quantity: orZero(sum(alloc.quantity)),
      stockItemId: alloc.stockItemId,
    }));

export const checkedOutMapOf = (
  rows: readonly CheckedOutQuantityRow[],
): ReadonlyMap<number, number> =>
  new Map(rows.map((row) => [row.stockItemId, Number(row.quantity)] as const));

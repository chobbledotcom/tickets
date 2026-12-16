import {
  among,
  amongConstants,
  type Counted,
  equal,
  inStatement,
  literal,
  orZero,
  sum,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { ACTIVE_ALLOCATION_STATUSES } from "#shared/stock/machines.ts";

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

/** Uses SQL literals for `status` so SQLite matches `idx_stock_allocations_active`. */
export const activeAllocation = (alloc: Node<"stock_allocations">) =>
  amongConstants(alloc.status, ACTIVE_ALLOCATION_STATUSES);

/** A reservation does not take stock out of a location. */
export const checkedOutQuantitiesQuery = (
  itemIds?: SqlStatement | readonly number[],
): RowsStatement<CheckedOutQuantityRow> =>
  from(tables.stock_allocations)
    .where((alloc) => [
      activeAllocation(alloc),
      // Literal alongside `activeAllocation` lets SQLite use `idx_stock_allocations_active`.
      equal(alloc.status, literal("checked_out")),
    ])
    .where((row) =>
      itemIds === undefined
        ? true
        : "sql" in itemIds
          ? inStatement(row.stockItemId, itemIds)
          : among(row.stockItemId, itemIds),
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

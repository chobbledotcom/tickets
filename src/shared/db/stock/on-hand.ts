// effects: pure
import {
  among,
  type Expr,
  minus,
  orZero,
  sum,
  valued,
  when,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { STOCK_ITEM_ON_HAND_STATUSES } from "#shared/stock/machines.ts";

export const loansFor = (stockItemId: number | Expr<number>) =>
  from(tables.stock_allocations)
    .as("loan")
    .where({ status: "checked_out", stockItemId });

/** Custody lasts until return, even after the last day of the order. */
export const outQuantity = (stockItemId: number | Expr<number>) =>
  loansFor(stockItemId).aggregate((loan) =>
    valued<number>(orZero(sum(loan.quantity))),
  );

export const onHandQuantity = (item: Node<"stock_items">) => {
  const here = among(item.status, STOCK_ITEM_ON_HAND_STATUSES);
  return when([[here, minus(item.quantity, outQuantity(item.id))]], 0);
};

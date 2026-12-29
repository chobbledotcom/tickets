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

const stockAllocations = (
  status: "checked_out" | "lost",
  alias: string,
  stockItemId: number | Expr<number>,
) => from(tables.stock_allocations).as(alias).where({ status, stockItemId });

export const loansFor = (stockItemId: number | Expr<number>) =>
  stockAllocations("checked_out", "loan", stockItemId);

const statusQuantity =
  (status: "checked_out" | "lost", alias: string) =>
  (stockItemId: number | Expr<number>) =>
    stockAllocations(status, alias, stockItemId).aggregate((row) =>
      valued<number>(orZero(sum(row.quantity))),
    );

/** Custody lasts until return, even after the last day of the order. */
export const outQuantity = statusQuantity("checked_out", "loan");

/** Lost stock already left the batch, so older reservations can exceed what remains. */
export const lostQuantity = statusQuantity("lost", "loss");

export const onHandQuantity = (item: Node<"stock_items">) => {
  const here = among(item.status, STOCK_ITEM_ON_HAND_STATUSES);
  return when([[here, minus(item.quantity, outQuantity(item.id))]], 0);
};

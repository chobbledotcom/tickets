/** Group stock rows by item and sum their quantity. */
import { type Expr, orZero, sum } from "#db/select/expression.ts";
import type { Query } from "#db/select/shape.ts";

export const quantityByStockItem = <
  Row extends {
    readonly quantity: Expr<number>;
    readonly stockItemId: Expr<number>;
  },
>(
  query: Query<Row>,
) =>
  query
    .groupBy((row) => [row.stockItemId])
    .select((row) => ({
      quantity: orZero(sum(row.quantity)),
      stockItemId: row.stockItemId,
    }));

import type { TxScope } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { StockItem } from "#db/stock/items.ts";
import { firstRowOn, movementInsertStatement } from "#db/stock/tx-writes.ts";
import type { SavedMovement } from "#shared/stock/items.ts";

/** Add one row to the history of an item, on the transaction of its write. */
export const recordMovement = (
  tx: TxScope,
  item: Pick<StockItem, "id" | "status">,
  movement: SavedMovement,
): Promise<unknown> => tx.execute(movementInsertStatement(item, movement));

/** Look up an existing movement row by client idempotency key on an open tx. */
export const findMovementByIdempotencyKey = (
  tx: TxScope,
  idempotencyKey: string,
) =>
  firstRowOn(
    tx,
    from(tables.stock_movements)
      .where({ idempotencyKey })
      .pick("fromStatus", "kind", "stockItemId", "toLocationId", "toStatus"),
  );

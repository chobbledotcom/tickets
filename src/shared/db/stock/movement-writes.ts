import type { TxScope } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { StockItem } from "#db/stock/items.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { insertInto, update } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type SavedMovement,
  savedMovementOrNull,
  statusChangeOf,
} from "#shared/stock/items.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";

export const movementWrite = (
  item: Pick<StockItem, "id" | "status">,
  movement: SavedMovement,
) =>
  insertInto(tables.stock_movements, {
    created: nowIso(),
    fromLocationId: movement.fromLocationId,
    fromStatus: movement.fromStatus,
    idempotencyKey: movement.idempotencyKey ?? null,
    kind: movement.kind,
    stockItemId: item.id,
    toLocationId: movement.toLocationId,
    toStatus: item.status,
  });

export type CustodyItem = Pick<StockItem, "id" | "name" | "trackingMode"> & {
  move?: { from: number; to: number };
};

/** Only a return can change the bin as well as the status. */
export const unitWrites = ({ id, move }: CustodyItem) => {
  const stored = {
    status: move ? ("checked_out" as const) : ("available" as const),
  };
  const status = requireValue(
    STOCK_ITEM_MACHINE.moves[stored.status][move ? "check_in" : "check_out"],
    "Invalid handover status",
  );
  const item = { id, status };
  const changes = move ? { locationId: move.to, status } : { status };
  const moved =
    move &&
    savedMovementOrNull(
      { locationId: move.from, status },
      { locationId: move.to },
    );
  return [
    update(tables.stock_items, changes).where({ id }),
    movementWrite(item, statusChangeOf(stored)),
    ...(moved ? [movementWrite(item, moved)] : []),
  ];
};

/** Add one row to the history of an item, on the transaction of its write. */
export const recordMovement = (
  tx: TxScope,
  ...args: Parameters<typeof movementWrite>
): Promise<unknown> => tx.execute(movementWrite(...args));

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

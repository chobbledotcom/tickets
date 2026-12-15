/** Shared transactional read/write and movement-recording primitives for stock tables. */

import { resultRows, type TxScope } from "#db/client.ts";
import { type RecordChanges, recordsOf } from "#db/record-table.ts";
import {
  and,
  type Condition,
  type Expr,
  equal,
} from "#db/select/expression.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { type SavedMovement, statusChangeOf } from "#shared/stock/items.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import type { StoredStatus } from "#shared/stock/status-machine.ts";

/** Read the first row of a statement on an open transaction, if any. */
export const firstRowOn = async <Row>(
  tx: TxScope,
  statement: RowsStatement<Row>,
): Promise<Row | undefined> => resultRows(await tx.execute(statement))[0];

/** Optimistic SQL guard matching a stored row's current revision and status. */
export const sameRevisionAndStatus =
  (stored: StoredStatus<string>) =>
  (live: {
    readonly revision: Expr<number>;
    readonly status: Expr<string>;
  }): Condition =>
    and(
      equal(live.revision, stored.revision),
      equal(live.status, stored.status),
    );

/** The one row that a guarded write gives back. The write runs in the
 *  transaction that read the row, so a write that gives no row is a fault. */
export const writtenRowOn = async <Row>(
  tx: TxScope,
  write: RowsStatement<Row>,
  id: number,
): Promise<Row> => {
  const [row] = firstOf(
    resultRows(await tx.execute(write)),
    `Stock row ${id} left its transaction`,
  );
  return row;
};

/** One guarded returning statement paired with its row id for batch checks. */
export type BatchReturningWrite<Row> = {
  readonly id: number;
  readonly statement: RowsStatement<Row>;
};

/** Run guarded returning writes in one round-trip, checking every row landed. */
export const writtenBatchOn = async <Row>(
  tx: TxScope,
  entries: readonly BatchReturningWrite<Row>[],
): Promise<Row[]> => {
  if (entries.length === 0) return [];
  const results = await tx.batch(entries.map((entry) => entry.statement));
  return entries.map((entry, index) => {
    const [row] = firstOf(
      resultRows<Row>(
        requireValue(
          results[index],
          `Stock batch missing result for ${entry.id}`,
        ),
      ),
      `Stock row ${entry.id} left its transaction`,
    );
    return row;
  });
};

/** Build one history insert statement for a stock item write. */
export const movementInsertStatement = (
  item: { readonly id: number; readonly status: StockItemStatus },
  movement: SavedMovement,
  created = nowIso(),
): SqlStatement =>
  insertInto(tables.stock_movements, {
    created,
    fromLocationId: movement.fromLocationId,
    fromStatus: movement.fromStatus,
    idempotencyKey: movement.idempotencyKey ?? null,
    kind: movement.kind,
    stockItemId: item.id,
    toLocationId: movement.toLocationId,
    toStatus: item.status,
  });

/** Add one row to the history of an item, on the transaction of its write. */
export const recordMovement = (
  tx: TxScope,
  item: { readonly id: number; readonly status: StockItemStatus },
  movement: SavedMovement,
): Promise<unknown> => tx.execute(movementInsertStatement(item, movement));

/** One guarded `stock_items` update plus optional `stock_movements` record. */
export type GuardedStockItemWrite = {
  readonly changes: RecordChanges<"stock_items">;
  readonly guard: (live: Node<"stock_items">) => Condition;
  readonly id: number;
  readonly movement?: SavedMovement;
};

/** Build a guarded status-change write and matching history row for one unit item. */
export const unitStatusWrite = (
  item: {
    readonly id: number;
    readonly revision: number;
    readonly status: StockItemStatus;
  },
  nextStatus: StockItemStatus,
): GuardedStockItemWrite => ({
  changes: { revision: item.revision + 1, status: nextStatus },
  guard: sameRevisionAndStatus(item),
  id: item.id,
  movement: statusChangeOf({ status: item.status }),
});

/** Apply guarded stock-item updates in one batch and build history inserts. */
export const planStockItemMovementsBatchOn = async (
  tx: TxScope,
  writes: readonly GuardedStockItemWrite[],
  now: string,
): Promise<{
  readonly movements: readonly SqlStatement[];
  readonly rows: readonly DecodedRowOf<"stock_items">[];
}> => {
  const itemRecords = recordsOf(tables.stock_items);
  const rows = await writtenBatchOn(
    tx,
    await Promise.all(
      writes.map(async ({ changes, guard, id }) => ({
        id,
        statement: await itemRecords.updateStatement(id, changes, guard),
      })),
    ),
  );
  const movements = writes.flatMap(({ id, movement }, index) =>
    movement === undefined
      ? []
      : [
          movementInsertStatement(
            requireValue(rows[index], `Missing updated stock item ${id}`),
            movement,
            now,
          ),
        ],
  );
  return { movements, rows };
};

/** Apply guarded stock-item updates and commit their history inserts. */
export const commitStockItemMovementsOn = async (
  tx: TxScope,
  writes: readonly GuardedStockItemWrite[],
  now = nowIso(),
): Promise<readonly DecodedRowOf<"stock_items">[]> => {
  const { movements, rows } = await planStockItemMovementsBatchOn(
    tx,
    writes,
    now,
  );
  if (movements.length > 0) await tx.batch(movements);
  return rows;
};

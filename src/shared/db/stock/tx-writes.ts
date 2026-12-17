/** Shared transactional read/write and movement-recording primitives for stock tables. */

import type { ResultSet } from "@libsql/client";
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
import { insertInto, update } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { requireSuccess } from "#shared/result.ts";
import { type SavedMovement, statusChangeOf } from "#shared/stock/items.ts";
import {
  STOCK_ITEM_MACHINE,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  type TrackingMode,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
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

const requireBatchRow = <Row>(
  results: readonly ResultSet[],
  entry: BatchReturningWrite<Row>,
  index: number,
): Row => {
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
};

/** Run guarded returning writes (plus optional extra guarded checks and
 *  trailing non-returning statements) in one round-trip, checking every
 *  guarded row landed. */
export const writtenBatchOn = async <Row>(
  tx: TxScope,
  entries: readonly BatchReturningWrite<Row>[],
  trailing: readonly SqlStatement[] = [],
  extraGuards: readonly BatchReturningWrite<unknown>[] = [],
): Promise<Row[]> => {
  const statements = [
    ...entries.map((entry) => entry.statement),
    ...extraGuards.map((entry) => entry.statement),
    ...trailing,
  ];
  if (statements.length === 0) return [];
  const results = await tx.batch(statements);
  extraGuards.forEach((entry, index) => {
    requireBatchRow(results, entry, entries.length + index);
  });
  return entries.map((entry, index) => requireBatchRow(results, entry, index));
};

const movementRecords = recordsOf(tables.stock_movements);

const movementInsertValues = <Receipt extends string | null>(
  stockItemId: number,
  movement: SavedMovement,
  toStatus: StockItemStatus,
  created: string,
  receiptJson: Receipt,
) => ({
  created,
  fromLocationId: movement.fromLocationId,
  fromStatus: movement.fromStatus,
  idempotencyKey: movement.idempotencyKey ?? null,
  kind: movement.kind,
  receiptJson,
  stockItemId,
  toLocationId: movement.toLocationId,
  toStatus,
});

/** Build one history insert statement for a stock item write (plain columns only). */
const movementInsertStatement = (
  item: { readonly id: number; readonly status: StockItemStatus },
  movement: SavedMovement,
  created = nowIso(),
): SqlStatement =>
  insertInto(
    tables.stock_movements,
    movementInsertValues(item.id, movement, item.status, created, null),
  );

/** Add one row to the history of an item, on the transaction of its write. */
export const recordMovement = (
  tx: TxScope,
  item: { readonly id: number; readonly status: StockItemStatus },
  movement: SavedMovement,
): Promise<unknown> => tx.execute(movementInsertStatement(item, movement));

/** History movement paired with the item's known post-write status so the
 *  insert can run inside the same batch as the item update. */
type PlannedMovement = SavedMovement & { readonly toStatus: StockItemStatus };

/** One guarded `stock_items` update plus optional `stock_movements` record. */
export type GuardedStockItemWrite = {
  readonly changes: RecordChanges<"stock_items">;
  readonly guard: (live: Node<"stock_items">) => Condition;
  readonly id: number;
  readonly movement?: PlannedMovement;
};

/** One guarded `stock_items` update paired with a required movement record. */
export type GuardedStockItemMovementWrite = GuardedStockItemWrite & {
  readonly movement: PlannedMovement;
};

/** Narrow guarded `stock_items` update touching only plaintext columns, so it
 *  can return just `id` without decrypting encrypted item fields. */
export type PlaintextStockItemWrite = Omit<GuardedStockItemWrite, "changes"> & {
  readonly changes: Pick<
    RecordChanges<"stock_items">,
    "locationId" | "quantity" | "revision" | "status"
  >;
};

type UnitState = StoredStatus<StockItemStatus> & { readonly id: number };
type UnitStatusWrite = PlaintextStockItemWrite & {
  readonly movement: PlannedMovement;
};

const unitStatusWrite = (
  item: UnitState,
  nextStatus: StockItemStatus,
): UnitStatusWrite => ({
  changes: { revision: item.revision + 1, status: nextStatus },
  guard: sameRevisionAndStatus(item),
  id: item.id,
  movement: {
    ...statusChangeOf({ status: item.status }),
    toStatus: nextStatus,
  },
});

const CUSTODY_EVENTS = {
  check_out: "check_out",
  mark_lost: "report_missing",
  return: "check_in",
} as const;

/** A return records the check-in before it restores a later reservation.
 *  Holds do not change the status of a unit. */
export const orderStatusWrites = (
  item: UnitState & { readonly trackingMode: TrackingMode },
  custody: keyof typeof CUSTODY_EVENTS | null,
  hasReservation: boolean,
): readonly UnitStatusWrite[] => {
  if (item.trackingMode !== UNIT_TRACKING_MODE) return [];
  const after =
    custody === null
      ? item
      : {
          id: item.id,
          ...requireSuccess(
            STOCK_ITEM_MACHINE.plan(item, {
              event: CUSTODY_EVENTS[custody],
              revision: item.revision,
            }),
          ),
        };
  const physical =
    custody === null ? [] : [unitStatusWrite(item, after.status)];
  if (after.status !== "available" && after.status !== "reserved") {
    return physical;
  }
  const status = hasReservation ? "reserved" : "available";
  return after.status === status
    ? physical
    : [...physical, unitStatusWrite(after, status)];
};

/** Build `stock_movements` insert statements for all writes that carry one. */
export const movementStatementsFor = (
  writes: readonly Pick<GuardedStockItemWrite, "id" | "movement">[],
  now: string,
): SqlStatement[] =>
  writes.flatMap(({ id, movement }) =>
    movement === undefined
      ? []
      : [
          movementInsertStatement(
            { id, status: movement.toStatus },
            movement,
            now,
          ),
        ],
  );

/** Build guarded plaintext `stock_items` updates returning only `id`. */
export const plaintextStockItemEntries = (
  writes: readonly PlaintextStockItemWrite[],
): BatchReturningWrite<{ readonly id: number }>[] =>
  writes.map(({ changes, guard, id }) => ({
    id,
    statement: update(tables.stock_items, changes)
      .where((live) => and(equal(live.id, id), guard(live)))
      .returning("id"),
  }));

/** Apply guarded stock-item updates and their history inserts in one batch,
 *  encoding any sealed movement receipt through the table's declared codec. */
export const commitStockItemMovementsOn = async (
  tx: TxScope,
  writes: readonly GuardedStockItemMovementWrite[],
  now = nowIso(),
): Promise<readonly DecodedRowOf<"stock_items">[]> => {
  const itemRecords = recordsOf(tables.stock_items);
  const [entries, movements] = await Promise.all([
    Promise.all(
      writes.map(async ({ changes, guard, id }) => ({
        id,
        statement: await itemRecords.updateStatement(id, changes, guard),
      })),
    ),
    Promise.all(
      writes.map(({ id, movement }) =>
        movementRecords.insertStatement(
          movementInsertValues(
            id,
            movement,
            movement.toStatus,
            now,
            movement.receiptJson ?? null,
          ),
        ),
      ),
    ),
  ]);
  return writtenBatchOn(tx, entries, movements);
};

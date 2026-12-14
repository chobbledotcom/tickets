/**
 * The write shapes that the stock tables share. A stock row keeps one text
 * unique through a blind index. Each write adds one to `revision`, and an
 * update names the revision that its page read, so a stale page changes
 * nothing.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import {
  clearAttributeLinksStatement,
  saveEntityAttributeOptionsTx,
} from "#db/attributes.ts";
import { indexedWrites, unclaimedInTable } from "#db/blind-index-writes.ts";
import {
  queryOnePrimary,
  resultRows,
  type TxScope,
  useTransaction,
  withTransaction,
} from "#db/client.ts";
import { imageLinks } from "#db/images.ts";
import { noteDeleteStatement } from "#db/notes/queries.ts";
import { type RecordChanges, recordsOf } from "#db/record-table.ts";
import {
  among,
  and,
  type Condition,
  type Expr,
  equal,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import {
  type DecodedRowOf,
  type TableHandle,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import { type RowsStatement, type SqlStatement, sql } from "#db/sql.ts";
import { stockSnapshotOn } from "#db/stock/attribute-snapshot.ts";
import { insertInto } from "#db/write.ts";
import { t } from "#i18n";
import { columnName } from "#shared/column-names.ts";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import { nowIso } from "#shared/now.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { SavedMovement } from "#shared/stock/items.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import { revisionIsStale } from "#shared/stock/revision.ts";
import type {
  StatusDeleteFailure,
  StatusState,
  StatusTransitionFailure,
  StoredStatus,
} from "#shared/stock/status-machine.ts";
import type {
  STOCK_TARGET_TABLES,
  StockTargetKind,
} from "#shared/stock/targets.ts";

/** The stock tables that carry a revision and a status machine. */
type StockTableName = (typeof STOCK_TARGET_TABLES)[StockTargetKind];

/** Every stock table addressed by integer `id`. */
type StockIdTableName = StockTableName | "stock_allocations" | "stock_pools";

/** Curried single-row primary finder shared by stock tables. */
export const findStockRow =
  <Name extends StockIdTableName>(table: TableHandle<Name>) =>
  (id: number): Promise<DecodedRowOf<Name> | null> =>
    recordsOf(table).findPrimary(id);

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

/** Read a stock location's id, path, and status inside an open transaction. */
export const readLocationSummaryOn = (tx: TxScope, locationId: number) =>
  firstRowOn(
    tx,
    from(tables.stock_locations)
      .where({ id: locationId })
      .pick("id", "path", "status"),
  );

/** The columns one save writes, and the text that its blind index covers. */
export type KeyedWrite<Name extends TableWithId, Field extends string> = {
  readonly columns: Omit<RecordChanges<Name>, Field>;
  readonly key: string;
};

export const SCAN_TOKEN_BYTES = 16;

/** Mint a permanent 128-bit QR scan token and its blind index for a new row. */
export const newScanTokenColumns = async () => {
  const scanToken = generateSecureToken(SCAN_TOKEN_BYTES);
  return { scanToken, scanTokenIndex: await hmacHash(scanToken) };
};

/** The save of a table that keeps one text unique. `field` holds the blind
 *  index, and `taken` is the error of a text that another row holds.
 *  `id` is null for a new row. `onCreate` supplies immutable create-only
 *  columns such as permanent scan tokens. */
export const keyedSave = <
  Name extends TableWithId,
  Field extends string,
  Taken extends string,
>(
  table: TableHandle<Name>,
  field: Field,
  taken: Taken,
  onCreate?: () => Promise<RecordChanges<Name>>,
) => {
  const indexed = indexedWrites({
    columns: (write: KeyedWrite<Name, Field>) => write.columns,
    index: {
      field,
      of: (write: KeyedWrite<Name, Field>) => hmacHash(write.key),
      taken,
      unclaimed: unclaimedInTable(columnName(field), table.name),
    },
    table,
  });
  return (
    id: number | null,
    input: KeyedWrite<Name, Field>,
    transaction?: TxScope,
  ) => indexed.save(id, input, transaction, onCreate);
};

/** The revision that the page of an update read. A create names none.
 *  Optional attribute option ids ride the same write transaction when sent. */
export type RevisionChecked = {
  readonly attributeOptionIds?: readonly number[] | undefined;
  readonly attributeRefusalMessage?: string | undefined;
  readonly expectedRevision: number | null;
};

/** Validate and write selected attribute options for a stock record when
 *  present in the save input. Runs on the save's open transaction. */
export const saveStockAttributesOn = async (
  tx: TxScope,
  kind: StockTargetKind,
  id: number,
  optionIds: readonly number[] | undefined,
  refusalMessage = t("attributes.record.invalid_choice"),
): Promise<void> => {
  if (optionIds === undefined) return;
  await saveEntityAttributeOptionsTx(tx, kind, id, optionIds, refusalMessage);
};

/** Delete every attribute link, note, and image use owned by one stock record. */
export const clearStockRecordLinks = (
  kind: StockTargetKind,
  id: number,
): SqlStatement[] => [
  clearAttributeLinksStatement({ id, kind }),
  noteDeleteStatement(kind, sql`${id}`),
  imageLinks.clearForItemStatement(itemLinkTargets.of(kind)(id)),
];

/** What a save reads before it writes: the stored row, or undefined when
 *  the row is new or gone. */
type ReadForSave = {
  readonly stored: { readonly revision: number } | undefined;
};

/** Refuse an update when its row left or its revision changed. */
const updateRefusal = (
  stored: ReadForSave["stored"],
  expectedRevision: number | null,
): "notFound" | "stale" | null => {
  if (stored === undefined) return "notFound";
  return revisionIsStale(stored, expectedRevision) ? "stale" : null;
};

/** The create and the update of one stock record. `read` reads what the
 *  save needs on its transaction. `save` writes the row at `revision`. An
 *  update of a row that is gone, or that changed after its page read it,
 *  writes nothing. */
export const revisionWrites = <
  Input extends RevisionChecked,
  Read extends ReadForSave,
  Row,
  Failure extends string,
>(spec: {
  read: (tx: TxScope, id: number | null) => Promise<Read>;
  save: (
    tx: TxScope,
    id: number | null,
    input: Input,
    read: Read,
    revision: number,
  ) => Promise<Result<Row, Failure>>;
}) => {
  const save = (
    id: number | null,
    expectedRevision: number | null,
    input: Input | ((tx: TxScope) => Promise<Input>),
    transaction?: TxScope,
  ): Promise<Result<Row, Failure | "notFound" | "stale">> =>
    useTransaction(transaction, async (tx) => {
      const read = await spec.read(tx, id);
      const refusal =
        id === null ? null : updateRefusal(read.stored, expectedRevision);
      if (refusal !== null) return errorResult(refusal);
      // A new row starts at revision 1.
      const values = typeof input === "function" ? await input(tx) : input;
      return spec.save(tx, id, values, read, (read.stored?.revision ?? 0) + 1);
    });
  return {
    create: (input: Input, transaction?: TxScope) =>
      save(null, null, input, transaction),
    update: (id: number, input: Input, transaction?: TxScope) =>
      save(id, input.expectedRevision, input, transaction),
    updateFrom: (
      id: number,
      expectedRevision: number | null,
      input: (tx: TxScope) => Promise<Input>,
      transaction?: TxScope,
    ) => save(id, expectedRevision, input, transaction),
  };
};

/** The first row of a read on an open transaction, or undefined when the
 *  read has no row. A save reads its stored row with it. */
export const firstRowOn = async <Row>(
  tx: TxScope,
  query: RowsStatement<Row>,
): Promise<Row | undefined> => {
  const [row] = resultRows(await tx.execute(query));
  return row;
};

/** Read a stock row after the open transaction checks its revision. */
export const readCheckedRowOn =
  <Name extends StockTableName>(table: TableHandle<Name>) =>
  async (tx: TxScope, id: number) =>
    requireValue(
      await firstRowOn(tx, recordsOf(table).byId(id).everyColumn()),
      `Row ${id} from ${table.name} left its transaction`,
    );

/** Whether a stock row exists on the primary, without decrypting any column. */
export const stockRowExistsPrimary =
  <Name extends StockIdTableName>(table: TableHandle<Name>) =>
  async (id: number): Promise<boolean> =>
    (await queryOnePrimary(recordsOf(table).byId(id).probe())) !== null;

/** The columns that the guard of a status write reads. */
type StatusColumns = {
  readonly id: Expr<number>;
  readonly revision: Expr<number>;
  readonly status: Expr<string>;
};

/** The read of the live revision and status of one row. */
type StoredStatusRead<Status extends string> = {
  readonly byId: (id: number) => {
    readonly pick: (
      revision: "revision",
      status: "status",
    ) => RowsStatement<StoredStatus<Status>>;
  };
};

/** What a status command needs of its table. The one-row reads and writes
 *  of a stock table hold this shape, so a caller gives `recordsOf(table)`.
 *  The compiler then checks the columns at the call, where it knows the
 *  table. */
type StatusRecords<Status extends string, Row> = StoredStatusRead<Status> & {
  readonly updateStatement: (
    id: number,
    changes: StoredStatus<Status>,
    guard: (row: StatusColumns) => Condition,
  ) => Promise<RowsStatement<Row>>;
};

/** The delete of the rows of one table that a guard keeps. `deleteFrom` of
 *  a stock table holds this shape. */
type StatusDelete = {
  readonly where: (where: (row: StatusColumns) => Condition) => {
    readonly returning: (id: "id") => RowsStatement<{ id: number }>;
  };
};

/** Run `work` on the live revision and status of one row, in a write
 *  transaction. A parallel delete can remove the row after the route loads
 *  it. */
const onStoredStatus = <Status extends string, Value, Failure extends string>(
  rows: StoredStatusRead<Status>,
  id: number,
  work: (
    tx: TxScope,
    stored: StoredStatus<Status>,
  ) => Promise<Result<Value, Failure>>,
): Promise<Result<Value, Failure | "notFound">> =>
  withTransaction(async (tx) => {
    const stored = await firstRowOn(
      tx,
      rows.byId(id).pick("revision", "status"),
    );
    return stored === undefined ? errorResult("notFound") : work(tx, stored);
  });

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

/** The delete of one stock row. Only a row in a status that its machine
 *  marks as deletable goes. The SQL delete checks the status again, and a
 *  delete that removes no row throws. `rows` is `recordsOf` of the table and
 *  `remove` is its `deleteFrom`. `before` names the rows that leave first. */
export const deleteStoredRow =
  <Status extends string>(spec: {
    before: (id: number) => readonly SqlStatement[];
    machine: {
      readonly deletable: (stored: StatusState<Status>) => boolean;
      readonly deletableStatuses: readonly Status[];
    };
    remove: StatusDelete;
    rows: StoredStatusRead<Status>;
  }) =>
  (id: number): Promise<Result<null, StatusDeleteFailure>> =>
    onStoredStatus(spec.rows, id, async (tx, row) => {
      if (!spec.machine.deletable(row)) return errorResult("not_retired");
      await tx.batch(spec.before(id));
      await writtenRowOn(
        tx,
        spec.remove
          .where((stored) =>
            and(
              equal(stored.id, id),
              among(stored.status, spec.machine.deletableStatuses),
            ),
          )
          .returning("id"),
        id,
      );
      return okResult(null);
    });

/** The row that a status command answers. `replayed` says that an earlier
 *  command with the same replay key wrote the row. */
type StatusCommandRow<Row> = Row & {
  attributeOptionIds: number[];
  replayed: boolean;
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

/** The status command of one stock record. `replay` answers the row that an
 *  earlier command with the same replay key wrote, or null. `machine.plan`
 *  checks the live revision and the table of moves. `check` runs an optional
 *  rule before the write. The SQL update checks the live revision and status
 *  again. `written` runs after the write, on the same transaction, and the
 *  activity line commits with it. `rows` is `recordsOf` of the table. */
export const statusCommand = <
  Status extends string,
  Row extends {
    readonly id: number;
    readonly name: string;
    readonly status: Status;
  },
  Command,
  ExtraFailure extends string = never,
>(spec: {
  activityName: string;
  check?: (
    tx: TxScope,
    id: number,
    next: StoredStatus<Status>,
    stored: StoredStatus<Status>,
    command: Command,
  ) => Promise<ExtraFailure | null>;
  machine: {
    readonly plan: (
      stored: StoredStatus<Status>,
      command: Command,
    ) => Result<StoredStatus<Status>, "refused" | "stale">;
  };
  replay?: (
    tx: TxScope,
    id: number,
    command: Command,
  ) => Promise<Result<
    Row & { attributeOptionIds: number[] },
    ExtraFailure
  > | null>;
  rows: StatusRecords<Status, Row>;
  target: StockTargetKind;
  written?: (
    tx: TxScope,
    row: Row,
    stored: StoredStatus<Status>,
    command: Command,
  ) => Promise<Row | undefined>;
}) => {
  type Outcome = Result<
    StatusCommandRow<Row>,
    ExtraFailure | "refused" | "stale"
  >;

  const writeOn = async (
    tx: TxScope,
    id: number,
    stored: StoredStatus<Status>,
    command: Command,
  ): Promise<Outcome> => {
    const planned = spec.machine.plan(stored, command);
    if (!planned.ok) return planned;
    const refused =
      (await spec.check?.(tx, id, planned.value, stored, command)) ?? null;
    if (refused !== null) return errorResult(refused);
    const row = await writtenRowOn(
      tx,
      await spec.rows.updateStatement(
        id,
        planned.value,
        sameRevisionAndStatus(stored),
      ),
      id,
    );
    const finalRow = (await spec.written?.(tx, row, stored, command)) ?? row;
    await logNameActivity(spec.activityName)(
      finalRow.name,
      `moved to ${finalRow.status}`,
      tx,
    );
    return okResult({
      ...(await stockSnapshotOn(tx, spec.target, finalRow)),
      replayed: false,
    });
  };

  return (
    id: number,
    command: Command,
  ): Promise<
    Result<StatusCommandRow<Row>, ExtraFailure | StatusTransitionFailure>
  > =>
    onStoredStatus<
      Status,
      StatusCommandRow<Row>,
      ExtraFailure | "refused" | "stale"
    >(spec.rows, id, async (tx, stored): Promise<Outcome> => {
      const earlier = (await spec.replay?.(tx, id, command)) ?? null;
      if (earlier === null) return writeOn(tx, id, stored, command);
      return earlier.ok
        ? okResult({ ...earlier.value, replayed: true })
        : earlier;
    });
};

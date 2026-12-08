/**
 * The write shapes that the stock tables share. A stock row keeps one text
 * unique through a blind index. Each write adds one to `revision`, and an
 * update names the revision that its page read, so a stale page changes
 * nothing.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { indexedWrites, unclaimedInTable } from "#db/blind-index-writes.ts";
import {
  queryOnePrimary,
  resultRows,
  type TxScope,
  useTransaction,
  withTransaction,
} from "#db/client.ts";
import { type RecordChanges, recordsOf } from "#db/record-table.ts";
import { among, and, equal, named } from "#db/select/expression.ts";
import type {
  DecodedRowOf,
  TableHandle,
  TableWithId,
} from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlName,
  typedSql,
} from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import { columnName } from "#shared/column-names.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { revisionIsStale } from "#shared/stock/revision.ts";
import type {
  StatusDeleteFailure,
  StatusState,
  StatusTransitionFailure,
  StoredStatus,
} from "#shared/stock/status-machine.ts";

/** The stock tables that carry a revision and a status machine. */
type StockRowByTable = {
  readonly stock_items: DecodedRowOf<"stock_items">;
  readonly stock_locations: DecodedRowOf<"stock_locations">;
};
type StockTableName = keyof StockRowByTable;
type StockRow<Name extends StockTableName> = StockRowByTable[Name];
type StockStatusOf<Name extends StockTableName> = StockRow<Name>["status"];

/** The columns one save writes, and the text that its blind index covers. */
export type KeyedWrite<Name extends TableWithId, Field extends string> = {
  readonly columns: Omit<RecordChanges<Name>, Field>;
  readonly key: string;
};

/** The save of a table that keeps one text unique. `field` holds the blind
 *  index, and `taken` is the error of a text that another row holds.
 *  `id` is null for a new row. */
export const keyedSave = <
  Name extends TableWithId,
  Field extends string,
  Taken extends string,
>(
  table: TableHandle<Name>,
  field: Field,
  taken: Taken,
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
  return (id: number | null, write: KeyedWrite<Name, Field>, tx: TxScope) =>
    id === null
      ? indexed.create(write, undefined, tx)
      : indexed.update(id, write, tx);
};

/** The revision that the page of an update read. A create names none. */
export type RevisionChecked = {
  readonly expectedRevision: number | null;
};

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
  (table: TableHandle<StockTableName>) =>
  async (id: number): Promise<boolean> =>
    (await queryOnePrimary(recordsOf(table).byId(id).probe())) !== null;

/** Read the live revision and status of one stock row inside a write
 *  transaction. */
const storedStatusQuery = <Name extends StockTableName>(
  table: TableHandle<Name>,
  id: number,
): RowsStatement<StoredStatus<StockStatusOf<Name>>> =>
  typedSql(
    sql`SELECT revision, status FROM ${sqlName(table.name)} WHERE id = ${id}`,
  );

/** Run `work` on the live row of a read, in a write transaction. A parallel
 *  delete can remove the row after the route loads it. */
const onStoredRow = <Stored, Value, Failure extends string>(
  query: RowsStatement<Stored>,
  work: (tx: TxScope, stored: Stored) => Promise<Result<Value, Failure>>,
): Promise<Result<Value, Failure | "notFound">> =>
  withTransaction(async (tx) => {
    const stored = await firstRowOn(tx, query);
    return stored === undefined ? errorResult("notFound") : work(tx, stored);
  });

/** The delete of one stock row. Only a row in a status that its machine
 *  marks as deletable goes. The SQL delete checks the status again.
 *  `beforeDelete` names any dependent rows that leave with it. */
export const deleteStoredRow =
  <Name extends StockTableName>(
    table: TableHandle<Name>,
    machine: {
      readonly deletable: (stored: StatusState<StockStatusOf<Name>>) => boolean;
      readonly deletableStatuses: readonly StockStatusOf<Name>[];
    },
    beforeDelete: (id: number) => readonly SqlStatement[] = () => [],
  ) =>
  (id: number): Promise<Result<null, StatusDeleteFailure>> =>
    onStoredRow(storedStatusQuery(table, id), async (tx, row) => {
      if (!machine.deletable(row)) return errorResult("not_retired");
      await tx.batch([
        ...beforeDelete(id),
        deleteFrom(table).where(() =>
          and(
            equal(named<number>(`${table.name}.id`), id),
            among(named<string>(`${table.name}.status`), [
              ...machine.deletableStatuses,
            ]),
          ),
        ),
      ]);
      return okResult(null);
    });

/** The status command of one stock record. `machine.plan` checks the live
 *  revision and the table of moves. `check` runs an optional rule before the
 *  write. The SQL update checks the live revision and status again. `written`
 *  runs after the write, on the same transaction, and the activity line
 *  commits with it. */
export const statusCommand = <
  Name extends StockTableName,
  Command,
  ExtraFailure extends string = never,
>(spec: {
  activityName: string;
  check?: (
    tx: TxScope,
    id: number,
    next: StoredStatus<StockStatusOf<Name>>,
  ) => Promise<ExtraFailure | null>;
  machine: {
    readonly plan: (
      stored: StoredStatus<StockStatusOf<Name>>,
      command: Command,
    ) => Result<StoredStatus<StockStatusOf<Name>>, "refused" | "stale">;
  };
  table: TableHandle<Name>;
  written?: (
    tx: TxScope,
    row: StockRow<Name>,
    stored: StoredStatus<StockStatusOf<Name>>,
  ) => Promise<unknown>;
}) => {
  type Row = StockRow<Name>;
  type Status = StockStatusOf<Name>;
  type Failure = ExtraFailure | StatusTransitionFailure;
  const rows = recordsOf(spec.table);
  return (id: number, command: Command): Promise<Result<Row, Failure>> =>
    onStoredRow<StoredStatus<Status>, Row, ExtraFailure | "refused" | "stale">(
      storedStatusQuery(spec.table, id),
      async (tx, stored) => {
        const planned = spec.machine.plan(stored, command);
        if (!planned.ok) return planned;
        const refused = spec.check
          ? await spec.check(tx, id, planned.value)
          : null;
        if (refused !== null) return errorResult(refused);
        const changes: RecordChanges<Name> =
          planned.value as RecordChanges<Name>;
        const [row] = firstOf(
          resultRows(
            await tx.execute(
              await rows.updateStatement(id, changes, () =>
                and(
                  equal(
                    named<number>(`${spec.table.name}.revision`),
                    stored.revision,
                  ),
                  equal(
                    named<string>(`${spec.table.name}.status`),
                    stored.status,
                  ),
                ),
              ),
            ),
          ),
          `Stock row ${id} left its transaction`,
        ) as [Row];
        if (spec.written) await spec.written(tx, row, stored);
        await logNameActivity(spec.activityName)(
          row.name,
          `moved to ${planned.value.status}`,
          tx,
        );
        return okResult(row);
      },
    );
};

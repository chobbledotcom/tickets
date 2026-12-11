/**
 * Writes to a table that keeps a value unique through a blind index.
 *
 * The write computes the index from its input and never accepts it from the
 * caller. Thus the sealed value and its index move together. The condition
 * that no other row holds the index is part of the INSERT or UPDATE
 * statement. Thus the check and the write are one atomic database operation.
 */

import type { BlindIndex } from "#crypto/sealed.ts";
import { resultRows, type TxScope, useTransaction } from "#db/client.ts";
import {
  existsOn,
  type NewRecord,
  type RecordChanges,
  recordsOf,
} from "#db/record-table.ts";
import { type Condition, wholeCondition } from "#db/select/expression.ts";
import type {
  DecodedRowOf,
  TableHandle,
  TableName,
  TableWithId,
} from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlJoin,
  sqlName,
} from "#db/sql.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** One table that must not hold the index. `excludeId` is the row that keeps
 *  its own index. `scope` names the columns that narrow the search, such as
 *  the source that an external id belongs to. */
export type IndexHolder = Readonly<{
  table: TableName;
  excludeId?: number;
  scope?: Readonly<Record<string, number>>;
}>;

/** The terms that pick the rows of one holder that hold the index. */
const holderTerms = (
  column: string,
  index: BlindIndex,
  holder: IndexHolder,
): SqlStatement[] => [
  sql`${sqlName(column)} = ${index}`,
  ...(holder.excludeId === undefined ? [] : [sql`id != ${holder.excludeId}`]),
  ...Object.entries(holder.scope ?? {}).map(
    ([name, value]) => sql`${sqlName(name)} = ${value}`,
  ),
];

/** True while no row of one holder holds the index. */
const holderMatch =
  (column: string, index: BlindIndex) =>
  (holder: IndexHolder): SqlStatement => {
    const terms = sqlJoin(holderTerms(column, index, holder), sql` AND `);
    return sql`NOT EXISTS (SELECT 1 FROM ${sqlName(holder.table)} WHERE ${terms})`;
  };

/** SQL condition that is true only while no listed table holds `index` in
 *  `column`. */
export const unclaimedIndexCondition = (
  column: string,
  index: BlindIndex,
  holders: readonly IndexHolder[],
): SqlStatement => sqlJoin(holders.map(holderMatch(column, index)), sql` AND `);

/** The condition builder every indexed write takes: the fresh blind index and
 *  the row being written, if any. */
export type UnclaimedIndex = (
  index: BlindIndex,
  id: number | undefined,
) => SqlStatement;

/** The condition that no other row of one table holds the index in `column`.
 *  An update leaves its own row out. */
export const unclaimedInTable =
  (column: string, table: IndexHolder["table"]) =>
  (index: BlindIndex, id?: number): SqlStatement =>
    unclaimedIndexCondition(column, index, [
      { ...(id === undefined ? {} : { excludeId: id }), table },
    ]);

/** The values of an indexed write: never the blind index, which the write
 *  computes. */
type WithoutIndex<Name extends TableWithId, Field extends string> = Omit<
  RecordChanges<Name>,
  Field
>;

/** One table's unique blind index, and the columns a write stores. */
export type IndexedTable<
  Name extends TableWithId,
  Input,
  Field extends string,
  Taken extends string,
> = Readonly<{
  table: TableHandle<Name>;
  index: Readonly<{
    /** The field that holds the index. */
    field: Field;
    /** The index of an input. Null when the input has no value to index. */
    of: (input: Input) => Promise<BlindIndex | null>;
    /** The error that a held index answers. */
    taken: Taken;
    unclaimed: UnclaimedIndex;
  }>;
  /** The columns an input writes, except the index. */
  columns: (input: Input) => WithoutIndex<Name, Field>;
}>;

/** One write against a stored id, or against `null` to create. */
type IdWrite<Id, Name extends TableWithId, Input, Taken> = (
  id: Id,
  input: Input,
  transaction?: TxScope,
) => WrittenRow<Name, Taken | "notFound">;

/** The create and update of one indexed table. A create also writes the
 *  columns that `writtenColumns` gives inside its transaction. `save` runs
 *  create for `id === null` and update for a stored id. */
export type IndexedWrites<Name extends TableWithId, Input, Taken> = Readonly<{
  create: (
    input: Input,
    writtenColumns?: (tx: TxScope) => Promise<RecordChanges<Name>>,
    transaction?: TxScope,
  ) => WrittenRow<Name, Taken>;
  save: (
    id: number | null,
    input: Input,
    transaction?: TxScope,
    writtenColumns?: (tx: TxScope) => Promise<RecordChanges<Name>>,
  ) => WrittenRow<Name, Taken | "notFound">;
  update: IdWrite<number, Name, Input, Taken>;
}>;

/** The row an indexed write stored, or the reason it stored none. */
type WrittenRow<Name extends TableWithId, Refusal> = Promise<
  Result<DecodedRowOf<Name>, Refusal>
>;

/** Conditional writes for a table with a unique blind index. Every write
 *  carries the unclaimed-index condition. An input without an index value
 *  writes without one. */
export const indexedWrites = <
  Name extends TableWithId,
  Input,
  Field extends string,
  Taken extends string,
>(
  spec: IndexedTable<Name, Input, Field, Taken>,
): IndexedWrites<Name, Input, Taken> => {
  const { index, table } = spec;
  const guard = (value: BlindIndex | null, id?: number): Condition =>
    value === null ? true : wholeCondition(index.unclaimed(value, id));

  /** Run one write of `input` with its fresh blind index, and answer from the
   *  row that the write gives back, if any. */
  const indexedWrite = <Answer>(
    input: Input,
    transaction: TxScope | undefined,
    write: (
      tx: TxScope,
      values: RecordChanges<Name>,
      value: BlindIndex | null,
    ) => Promise<RowsStatement<DecodedRowOf<Name>>>,
    answer: (
      row: DecodedRowOf<Name> | undefined,
      tx: TxScope,
    ) => Promise<Answer> | Answer,
  ): Promise<Answer> =>
    useTransaction(transaction, async (tx) => {
      const value = await index.of(input);
      const values = {
        ...spec.columns(input),
        [index.field]: value,
      } as RecordChanges<Name>;
      const [row] = resultRows(
        await tx.execute(await write(tx, values, value)),
      );
      return answer(row, tx);
    });

  const create: IndexedWrites<Name, Input, Taken>["create"] = (
    input,
    writtenColumns,
    transaction,
  ) =>
    indexedWrite(
      input,
      transaction,
      async (tx, values, value) =>
        recordsOf(table).insertStatement(
          // The values name every column of a new row.
          {
            ...values,
            ...(writtenColumns === undefined ? {} : await writtenColumns(tx)),
          } as NewRecord<Name>,
          { when: guard(value) },
        ),
      (row) => (row === undefined ? errorResult(index.taken) : okResult(row)),
    );

  const update: IndexedWrites<Name, Input, Taken>["update"] = (
    id,
    input,
    transaction,
  ) =>
    indexedWrite(
      input,
      transaction,
      (_tx, values, value) =>
        recordsOf(table).updateStatement(id, values, () => guard(value, id)),
      // The failed update cannot tell a missing row from a held index, so
      // only this rejection path reads the row.
      async (row, tx) =>
        row
          ? okResult(row)
          : errorResult(
              (await existsOn(tx, recordsOf(table).byId(id)))
                ? index.taken
                : "notFound",
            ),
    );

  return {
    create,
    save: (id, input, transaction, writtenColumns) =>
      id === null
        ? create(input, writtenColumns, transaction)
        : update(id, input, transaction),
    update,
  };
};

/** Wrap one transactional `save(tx, id | null, input)` as the `{ create, update }`
 *  pair that `resultWrites` takes. */
export const saveWritePair = <Input, Row, Failure>(
  saveTx: (
    tx: TxScope,
    id: number | null,
    input: Input,
  ) => Promise<Result<Row, Failure>>,
) => {
  const run = (
    id: number | null,
    input: Input,
    transaction?: TxScope,
  ): Promise<Result<Row, Failure>> =>
    useTransaction(transaction, (tx) => saveTx(tx, id, input));
  return {
    create: (input: Input, transaction?: TxScope) =>
      run(null, input, transaction),
    update: run,
  };
};

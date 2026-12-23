/**
 * The removal of rows together with the rows that belong to them. A child
 * table names its parent row in one column, so the child rows go first and
 * no child outlives its parent.
 */

import { executeBatchWithResults } from "#db/client.ts";
import type { RecordTarget, RecordTargets } from "#db/record-target.ts";
import { idAmong, named, type ValuesStatement } from "#db/select/expression.ts";
import type { TableHandle, TableWithId } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { deleteWhere } from "#db/write.ts";
import { requireValue } from "#shared/required-value.ts";

/** A table whose rows belong to a row of another table, and the column that
 *  holds the id of that row. */
export type ChildRows = readonly [table: TableHandle, column: string];

/** The rows to remove: one id, or the ids that a read gives. */
type RemovedIds = number | ValuesStatement<number>;

/** The deletes that remove the rows of `table` with these ids, after the
 *  child rows of each table in `children`. */
export const removalWithChildren =
  (table: TableHandle<TableWithId>, children: readonly ChildRows[]) =>
  (ids: RemovedIds): SqlStatement[] =>
    [...children, [table, "id"] as const].map(([rows, column]) =>
      deleteWhere(rows, idAmong(named<number>(`${rows.name}.${column}`), ids)),
    );

/** Run the deletes of one row and its child rows as one batch. Return true
 *  when the batch removes the parent row, or false when it is already gone. */
export const inOneBatch =
  (removal: (id: number) => SqlStatement[]) =>
  async (id: number): Promise<boolean> => {
    const results = await executeBatchWithResults(removal(id));
    return (
      requireValue(results.at(-1), "Missing parent delete result")
        .rowsAffected > 0
    );
  };

/** The delete of every row of `table` that hangs off one record. */
export const targetRowsRemoval =
  <Kind extends string>(table: TableHandle, targets: RecordTargets<Kind>) =>
  (target: RecordTarget<Kind>): SqlStatement =>
    deleteWhere(table, targets.where(target));

// effects: pure
/** Bounded transaction batching for database restore replay. */

import { DELETE_CONTENT_REVISION } from "#db/revision-sql.ts";
import type { SqlStatement } from "#db/sql.ts";
import { reduce } from "#fp";
import { utf8ByteLength } from "#shared/bytes.ts";

// Each dump statement already contains up to 100 rows. Keep both the work and
// HTTP body of a remote libSQL transaction bounded while combining enough work
// to avoid one network round trip per statement.
const RESTORE_BATCH_STATEMENT_LIMIT = 50;
export const RESTORE_BATCH_BYTE_LIMIT = 512 * 1024;

export const insertTableOrNull = (statement: string): string | null => {
  const table = /^INSERT\s+INTO\s+(?<table>"?[A-Za-z_]\w*"?)\s*\(/i.exec(
    statement,
  )?.groups?.table;
  return table === undefined ? null : table.replaceAll('"', "");
};

const isSettingsInsert = (statement: SqlStatement): boolean =>
  insertTableOrNull(statement.sql) === "settings";

const flushRestoreBatch = (statements: SqlStatement[]): SqlStatement[] =>
  statements.some(isSettingsInsert)
    ? [...statements, DELETE_CONTENT_REVISION]
    : statements;

type RestoreBatchState = {
  completed: SqlStatement[][];
  current: { bytes: number; statements: SqlStatement[] };
};

/** Split restore statements into bounded batches and keep content_revision
 * absent until every batch and deferred schema rebuild completes. */
export const restoreBatches = ([first, ...statements]: [
  SqlStatement,
  ...SqlStatement[],
]): SqlStatement[][] => {
  const initial: RestoreBatchState = {
    completed: [],
    current: { bytes: utf8ByteLength(first.sql), statements: [first] },
  };
  const result = reduce((state: RestoreBatchState, statement: SqlStatement) => {
    const bytes = utf8ByteLength(statement.sql);
    const { current } = state;
    const reserve =
      isSettingsInsert(statement) || current.statements.some(isSettingsInsert)
        ? 1
        : 0;
    if (
      current.statements.length + reserve >= RESTORE_BATCH_STATEMENT_LIMIT ||
      current.bytes + bytes > RESTORE_BATCH_BYTE_LIMIT
    ) {
      // single-assignment-ignore: accumulate completed restore batches in O(n)
      state.completed.push(flushRestoreBatch(current.statements));
      // single-assignment-ignore: start next bounded restore batch
      state.current = { bytes, statements: [statement] };
    } else {
      // single-assignment-ignore: append statement to current restore batch
      current.statements.push(statement);
      // single-assignment-ignore: accumulate batch UTF-8 byte length
      current.bytes += bytes;
    }
    return state;
  }, initial)(statements);
  // single-assignment-ignore: flush final restore batch into result list
  result.completed.push(flushRestoreBatch(result.current.statements));
  return result.completed;
};

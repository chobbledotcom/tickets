import {
  type InStatement,
  LibsqlBatchError,
  LibsqlError,
  type ResultSet,
} from "@libsql/client";
import { advanceContentRevision } from "#db/revision-sql.ts";
import { sqlOf, writeSqlOf } from "#db/sql-text.ts";
import { requireValue } from "#shared/required-value.ts";

export const writesRows = (statement: InStatement): boolean =>
  /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(writeSqlOf(sqlOf(statement)));

type RunBatch = (statements: InStatement[]) => Promise<ResultSet[]>;

/** libsql adds the error code twice when it wraps a failed statement in a batch. */
const rethrowWriteError = (error: unknown): never => {
  if (
    error instanceof LibsqlBatchError &&
    error.statementIndex === 0 &&
    error.cause instanceof Error
  ) {
    throw new LibsqlError(
      error.cause.message,
      error.code,
      error.extendedCode,
      error.rawCode,
      error,
    );
  }
  throw error;
};

/** A SELECT or a schema command stays on the native single-statement path. */
export const executeWithRevision = async (
  statement: InStatement,
  execute: () => Promise<ResultSet>,
  batch: RunBatch,
  token: () => string,
): Promise<ResultSet> => {
  if (!writesRows(statement)) return execute();
  const results = await batch([
    statement,
    advanceContentRevision(token(), true),
  ]).catch(rethrowWriteError);
  return requireValue(results[0], "Write result is missing");
};

/** SQLite reports only the last write count. Two writes always change the revision. */
export const batchWithRevision = async (
  statements: InStatement[],
  batch: RunBatch,
  token: () => string,
): Promise<ResultSet[]> => {
  const firstWrite = statements.findIndex(writesRows);
  if (firstWrite < 0) return batch(statements);
  const moreWrites = statements.some(
    (statement, index) => index > firstWrite && writesRows(statement),
  );
  const results = await batch([
    ...statements,
    advanceContentRevision(token(), !moreWrites),
  ]);
  // single-assignment-ignore: discard the private result without a second array copy
  results.pop();
  return results;
};

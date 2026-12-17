/**
 * Database client setup and core query, batch, and transaction runners.
 *
 * The low-level runners record every statement for the query log, so helpers
 * built on them are timed and counted automatically.
 */

import type { Client, ResultSet, TransactionMode } from "@libsql/client";
import { mustReadFromPrimary } from "#db/primary-reads.ts";
import { enforceTransactionRoundTripGuard, trackSql } from "#db/query-log.ts";
import {
  createDbClient,
  invalidateForSql,
  retryOnTransientDatabaseError,
  withRoundTripGuard,
} from "#db/round-trip-guard.ts";
import {
  type Read,
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlName,
} from "#db/sql.ts";
import { isReadSql, writesRows } from "#db/sql-text.ts";
import type { StatementClient } from "#db/statement-client.ts";
import { trackedTxBatch, trackedTxExecute } from "#db/tracked-transaction.ts";
import { lazyRef } from "#fp";
import { makeCounter } from "#shared/counter.ts";
import { getEnv } from "#shared/env.ts";
import { collectItemsAsync } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
import { serialQueue } from "#shared/serial-queue.ts";
import { withSubrequestReserve } from "#shared/subrequest-budget.ts";

const [dbGetter, dbSetter] = lazyRef(createDbClient);

/** Get or create database client. */
export const getDb = (): StatementClient => withRoundTripGuard(dbGetter());

/** Run schema statements as one script in one round trip. */
export const executeScript = async (
  statements: readonly SqlStatement[],
): Promise<void> => {
  const bound = statements.find((statement) => statement.args.length > 0);
  if (bound) {
    throw new Error(`A script statement cannot bind values: ${bound.sql}`);
  }
  const write = statements.find(writesRows);
  if (write) {
    throw new Error(`A script statement cannot write rows: ${write.sql}`);
  }
  const script = `${statements.map((statement) => statement.sql).join(";\n")};`;
  await withRoundTripGuard(dbGetter()).executeMultiple(script);
};

/** Set database client (for testing). */
export const setDb = (client: Client | StatementClient | null): void =>
  // A StatementClient is a libsql client behind a narrower type.
  dbSetter(client as Client | null);

declare const RESULT_ROWS: unique symbol;

/** A result whose rows have the type that its statement names. */
export type RowsResult<Row> = ResultSet & { readonly [RESULT_ROWS]?: Row };

/** Run one statement, preserving typed rows when the statement declares them. */
export type RunStatement = {
  <Row>(statement: RowsStatement<Row>): Promise<RowsResult<Row>>;
  (statement: SqlStatement): Promise<ResultSet>;
};

/** Cast libsql ResultSet rows to a typed array (single centralized assertion). */
export const resultRows = <T>(result: RowsResult<T>): T[] => result.rows as T[];

/** A single-statement runner: takes one statement and resolves to `T`. */
type StatementRunner<T> = (statement: SqlStatement) => Promise<T>;

const executeTrackedStatement: StatementRunner<ResultSet> = (statement) =>
  trackSql(statement.sql, () => getDb().execute(statement));

/**
 * Run a single statement, track it for the query log, and invalidate any
 * caches depending on the mutated table.
 */
export const execute: RunStatement = async (statement: SqlStatement) => {
  const result = await executeTrackedStatement(statement);
  invalidateForSql(statement.sql);
  return result;
};

/** Run a single statement without firing table-scoped cache invalidation. */
export const executeWithoutCacheInvalidation: StatementRunner<ResultSet> =
  executeTrackedStatement;

/** The first row of a result set, or null when it returned none. */
const firstRowOrNull = <T>(result: ResultSet): T | null => {
  const [first] = resultRows<T>(result);
  return first === undefined ? null : first;
};

/** Query all rows from the primary so callers read their own writes. */
export const queryAllPrimary = async <T>(statement: Read<T>): Promise<T[]> => {
  const [result] = await queryBatchPrimary([statement]);
  return resultRows<T>(requireValue(result, "Primary batch result missing"));
};

/** Query all rows as a typed array, pinning to the primary when required. */
export const queryAll = async <T>(statement: Read<T>): Promise<T[]> =>
  mustReadFromPrimary() &&
  primaryReadMode() !== "read" &&
  isReadSql(statement.sql)
    ? queryAllPrimary<T>(statement)
    : resultRows<T>(await execute(statement));

/** A read of the first row, or of null when the query returns none. */
type OneRow = <T>(statement: Read<T>) => Promise<T | null>;

const firstRowOn =
  (readAll: typeof queryAll): OneRow =>
  async (statement) =>
    (await readAll(statement))[0] ?? null;

/** Query one row, or null when the query returns none. */
export const queryOne = firstRowOn(queryAll);

/** A read of one required row that names the query when no row exists. */
const requiredOn =
  (one: OneRow, label: string) =>
  async <T>(statement: Read<T>): Promise<T> => {
    const found = await one<T>(statement);
    if (found === null) {
      throw new Error(`${label} query returned no rows: ${statement.sql}`);
    }
    return found;
  };

/** Query one required row and name the failed query when none exists. */
export const requireOne = requiredOn(queryOne, "Required");

/** Query an optional row on the primary. */
export const queryOnePrimary = firstRowOn(queryAllPrimary);

/** Query one required row from the primary. */
export const requireOnePrimary = requiredOn(
  queryOnePrimary,
  "Required primary",
);

/** True when the query returns at least one row. */
export const rowExists = async (statement: SqlStatement): Promise<boolean> =>
  (await queryOne<unknown>(statement)) !== null;

/** Run a query whose single selected column is aliased `id` and return the ids. */
export const queryIdColumn = async (
  statement: SqlStatement,
): Promise<number[]> => {
  const rows = await queryAll<{ id: number }>(statement);
  return rows.map((r) => r.id);
};

/** Count rows in a table, optionally filtered by a WHERE predicate. */
export const countRows = async (
  table: string,
  where?: SqlStatement,
): Promise<number> => {
  // COUNT(*) always returns one row.
  const row = await requireOne<{ n: number }>(
    where === undefined
      ? sql`SELECT COUNT(*) AS n FROM ${sqlName(table)}`
      : sql`SELECT COUNT(*) AS n FROM ${sqlName(table)} WHERE ${where}`,
  );
  return Number(row.n);
};

/** Execute a batch with query logging, then invalidate mutated table caches. */
const runBatch = async (
  statements: SqlStatement[],
  mode: TransactionMode,
  invalidate: boolean,
  isRead: boolean,
): Promise<ResultSet[]> => {
  const sqls = statements.map(({ sql }) => sql);
  const results = await trackSql(sqls, () =>
    retryOnTransientDatabaseError(() => getDb().batch(statements, mode), {
      isRead,
    }),
  );
  for (const stmt of statements) {
    if (invalidate) invalidateForSql(stmt.sql);
  }
  return results;
};

/** Write a batch without firing cache invalidation. */
export const executeBatchWithoutCacheInvalidation = (
  statements: SqlStatement[],
): Promise<ResultSet[]> => runBatch(statements, "write", false, false);

/** The result of each statement of a batch, in its place. */
export type ResultsOf<Statements extends readonly SqlStatement[]> = {
  -readonly [Index in keyof Statements]: Statements[Index] extends RowsStatement<
    infer Row
  >
    ? RowsResult<Row>
    : ResultSet;
};

/** Run several statements as one batch and return each typed result in order. */
export type BatchExecutor = <const Statements extends readonly SqlStatement[]>(
  statements: Statements,
) => Promise<ResultsOf<Statements>>;

/** Cast libsql batch results to match their statement types. */
export const resultsOf = <Statements extends readonly SqlStatement[]>(
  results: ResultSet[],
): ResultsOf<Statements> => results as ResultsOf<Statements>;

/** Reject any non-SELECT statement passed to a read-only batch or snapshot. */
const requireReadStatements = (statements: readonly SqlStatement[]): void => {
  for (const statement of statements) {
    if (!isReadSql(statement.sql)) {
      throw new Error(
        `Read-only batch executors accept only SELECT statements: ${statement.sql}`,
      );
    }
  }
};

/** Create a batch executor for a fixed or per-call transaction mode. */
const batchFor =
  (
    mode: TransactionMode | (() => TransactionMode),
    isRead: boolean,
  ): BatchExecutor =>
  async (statements) => {
    if (isRead) requireReadStatements(statements);
    return resultsOf(
      await runBatch(
        [...statements],
        typeof mode === "function" ? mode() : mode,
        true,
        isRead,
      ),
    );
  };

/** Local SQLite has no replica and write mode takes a needless lock. */
const primaryReadMode = (): TransactionMode => {
  const url = getEnv("DB_URL");
  return url === ":memory:" || url?.startsWith("file:") ? "read" : "write";
};

/** Execute multiple read queries in a single round-trip. */
export const queryBatch = batchFor(
  () => (mustReadFromPrimary() ? primaryReadMode() : "read"),
  true,
);

/** Execute a SELECT-only batch pinned to the primary. */
export const queryBatchPrimary = batchFor("write", true);

/** Write statements in order in one transaction, returning every ResultSet. */
export const executeBatchWithResults = batchFor("write", false);

/** Execute multiple write statements, discarding results. */
export const executeBatch = async (
  statements: SqlStatement[],
): Promise<void> => {
  await executeBatchWithResults(statements);
};

/** The slice of an open transaction handed to a transaction callback. */
export type TxScope = {
  batch: BatchExecutor;
  execute: RunStatement;
};

/** Read pre-update state through an open write transaction. */
export type TransactionStateReader<State> = (
  tx: TxScope,
  id: number,
) => Promise<State | null>;

type TransactionWork<T> = (tx: TxScope) => Promise<T>;

type TransactionRunner = <T>(work: TransactionWork<T>) => Promise<T>;

const runWriteTransactionOnce = async <T>(
  work: TransactionWork<T>,
  invalidateCaches: boolean,
): Promise<T> => {
  const tx = await getDb().transaction("write");
  const statementCount = makeCounter(1);
  const recordRoundTrip = (sqlText: string): void => {
    enforceTransactionRoundTripGuard(statementCount.next(), sqlText);
  };
  try {
    const { items: writtenSql, result } = await collectItemsAsync<string, T>(
      (emit) => {
        const scope: TxScope = {
          batch: async (statements) => {
            const sqls = statements.map((statement) => statement.sql);
            for (const text of sqls) emit(text);
            recordRoundTrip(sqls.join("; "));
            return resultsOf(await trackedTxBatch(tx)([...statements]));
          },
          execute: (statement: SqlStatement) => {
            emit(statement.sql);
            recordRoundTrip(statement.sql);
            return trackedTxExecute(tx)(statement);
          },
        };
        return work(scope);
      },
    );
    await tx.commit();
    if (invalidateCaches) {
      for (const stmt of writtenSql) invalidateForSql(stmt);
    }
    return result;
  } catch (error) {
    // Ignore rollback errors after an already-aborted transaction.
    await tx.rollback().catch(() => undefined);
    throw error;
  }
};

/** Queue work that must not compete with an interactive write. */
const queueWrite = serialQueue();

/** Wait for earlier writes, then run one background statement. */
export const executeQueuedWrite: RunStatement = (statement: SqlStatement) =>
  queueWrite(() => execute(statement));

/** Reserve one subrequest so a write transaction can always roll back. */
const TRANSACTION_ROLLBACK_SUBREQUEST_RESERVE = {
  database: 1,
  external: 0,
  total: 1,
};

/**
 * Run multi-step writes inside a serialized write transaction with lock retry.
 * Cache invalidation runs after commit unless `invalidateCaches` is false.
 */
export const withTransaction = <T>(
  work: TransactionWork<T>,
  { invalidateCaches = true }: { invalidateCaches?: boolean } = {},
): Promise<T> =>
  queueWrite(() =>
    retryOnTransientDatabaseError(
      () =>
        withSubrequestReserve(TRANSACTION_ROLLBACK_SUBREQUEST_RESERVE, () =>
          runWriteTransactionOnce(work, invalidateCaches),
        ),
      { isRead: false },
    ),
  );

/** Run work on the caller's open transaction, or open a new write transaction. */
export const useTransaction = <T>(
  transaction: TxScope | undefined,
  work: TransactionWork<T>,
): Promise<T> =>
  transaction === undefined ? withTransaction(work) : work(transaction);

const runOnTx =
  <Arg>(
    direct: (arg: Arg) => Promise<unknown>,
    onTx: (tx: TxScope, arg: Arg) => Promise<unknown>,
  ) =>
  async (arg: Arg, tx?: TxScope): Promise<void> => {
    await (tx === undefined ? direct(arg) : onTx(tx, arg));
  };

/** Run one statement on an open transaction when supplied, or directly. */
export const executeOn = runOnTx(execute, (tx, statement: SqlStatement) =>
  tx.execute(statement),
);

/** Run a write batch on an open transaction when supplied, or as its own batch. */
export const executeBatchOn = runOnTx(
  executeBatch,
  (tx, statements: SqlStatement[]) => tx.batch(statements),
);

/** Run read-only work against one consistent database snapshot. */
export const withReadSnapshot: TransactionRunner = (work) =>
  retryOnTransientDatabaseError(
    async () => {
      const tx = await getDb().transaction("read");
      const batch: BatchExecutor = async (statements) => {
        requireReadStatements(statements);
        return resultsOf(await trackedTxBatch(tx)([...statements]));
      };
      const execute = (statement: SqlStatement): Promise<ResultSet> => {
        requireReadStatements([statement]);
        return trackedTxExecute(tx)(statement);
      };
      try {
        return await work({ batch, execute });
      } finally {
        tx.close();
      }
    },
    { isRead: true },
  );

/** Run a write with RETURNING and throw if no row was returned. */
export const executeReturningRow = async <T>(
  statement: SqlStatement,
): Promise<T> => {
  const row = firstRowOrNull<T>(await execute(statement));
  if (row === null) {
    throw new Error(`Write returned no row: ${statement.sql}`);
  }
  return row;
};

/** Read the positive integer primary key from an INSERT RETURNING result. */
export const insertedRowId = (
  result: ResultSet,
  primaryKey: string = "id",
): number => {
  const id = resultRows<Record<string, unknown>>(result)[0]?.[primaryKey];
  if (typeof id === "number" && Number.isInteger(id) && id > 0) return id;
  throw new Error(
    `INSERT did not return the ${primaryKey} of the row it wrote (got ${JSON.stringify(
      id,
    )})`,
  );
};

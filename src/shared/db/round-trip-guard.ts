/**
 * Database client construction, round-trip budget wrapping, transient retries,
 * and SQL write cache invalidation.
 */

import type {
  Client,
  InStatement,
  ResultSet,
  Transaction,
  TransactionMode,
} from "@libsql/client";
import {
  DatabaseBusyError,
  FILE_TRANSIENT_ERROR_BACKOFF_MS,
  TRANSIENT_ERROR_BACKOFF_MS,
} from "#db/busy-error.ts";
import { decodeResult, decodeResults } from "#db/codecs/decode.ts";
import { createDatabaseClient } from "#db/database-client.ts";
import { classifyDatabaseError, DATABASE_RETRY } from "#db/errors.ts";
import {
  beginTransaction,
  type TransactionOperation,
  wrapExecute,
  wrapTransactionOperations,
} from "#db/libsql-call.ts";
import { countDatabaseRoundTrip } from "#db/query-log.ts";
import { batchWithRevision, executeWithRevision } from "#db/revision-writes.ts";
import { isReadSql, sqlOf, writeSqlOf } from "#db/sql-text.ts";
import { extractUpdateColumns } from "#db/update-columns.ts";
import { once } from "#fp";
import { invalidateCachesForWrite } from "#shared/cache-registry.ts";
import { getEnv } from "#shared/env.ts";
import { proxyMembers } from "#shared/proxy-members.ts";
import { requireValue } from "#shared/required-value.ts";
import { retryWithBackoff } from "#shared/retry.ts";

const WRITE_TABLE_RE =
  /^\s*(?:insert(?:\s+or\s+\w+)?\s+into|replace\s+into|update(?:\s+or\s+\w+)?|delete\s+from)\s+["'`]?(\w+)/i;

/**
 * Invalidate every cache depending on the table mutated by `statement`.
 * UPDATE statements narrow invalidation to their assigned SET columns.
 */
export const invalidateForSql = (statement: string): void => {
  const writeSql = writeSqlOf(statement);
  const match = WRITE_TABLE_RE.exec(writeSql);
  if (!match) return;
  const table = requireValue(
    match[1],
    "Write table name capture missing",
  ).toLowerCase();
  const firstWord = requireValue(
    writeSql.trimStart().split(/\s/)[0],
    "Write statement keyword missing",
  ).toLowerCase();
  invalidateCachesForWrite(table, {
    updatedColumns:
      firstWord === "update" ? extractUpdateColumns(writeSql) : null,
  });
};

/** Select the retry ladder for the configured database URL. */
const transientErrorBackoffMs = (): readonly number[] =>
  getEnv("DB_URL")?.startsWith("file:")
    ? FILE_TRANSIENT_ERROR_BACKOFF_MS
    : TRANSIENT_ERROR_BACKOFF_MS;

/**
 * Retry a database operation according to {@link DATABASE_RETRY}.
 * Lock exhaustion raises {@link DatabaseBusyError}.
 */
export const retryOnTransientDatabaseError = <T>(
  run: () => Promise<T>,
  { isRead }: { isRead: boolean },
): Promise<T> =>
  retryWithBackoff(run, transientErrorBackoffMs(), (error, { attempt }) => {
    const kind = classifyDatabaseError(error);
    const rule = DATABASE_RETRY[kind][isRead ? "read" : "write"];
    const retries = rule === "ladder" ? transientErrorBackoffMs().length : rule;
    if (attempt < retries) return;
    if (kind === "locked") throw new DatabaseBusyError();
    throw error;
  });

/** Construct the raw libsql client from environment variables. */
export const createDbClient = (): Client => {
  const url = getEnv("DB_URL");
  if (!url) {
    throw new Error("DB_URL environment variable is required");
  }
  // exactOptionalPropertyTypes rejects explicit undefined for authToken.
  return createDatabaseClient({
    authToken: getEnv("DB_TOKEN"),
    url,
  } as Parameters<typeof createDatabaseClient>[0]);
};

const GUARDED_CLIENT = Symbol("guarded-db-client");

const databaseRoundTrip = <T>(
  operation: string,
  run: () => T,
  enforceBudget = true,
): T => {
  countDatabaseRoundTrip(operation, enforceBudget);
  return run();
};

const newRevisionToken = (): string => crypto.randomUUID();

const executeWithTransientRetry = (client: Client) =>
  wrapExecute(client, async (statement, execute) =>
    decodeResult(
      statement,
      await retryOnTransientDatabaseError(
        () =>
          databaseRoundTrip("statement", () =>
            executeWithRevision(
              statement,
              execute,
              (statements) => client.batch(statements, "write"),
              newRevisionToken,
            ),
          ),
        { isRead: isReadSql(sqlOf(statement)) },
      ),
    ),
  );

const TRANSACTION_OPERATION: Record<TransactionOperation, string> = {
  batch: "transaction batch",
  commit: "transaction commit",
  execute: "transaction statement",
  executeMultiple: "transaction script",
  rollback: "transaction rollback",
};

const decodingTransaction = (transaction: Transaction): Transaction => {
  const token = once(newRevisionToken);
  const batch = transaction.batch.bind(transaction);
  return proxyMembers(transaction, {
    batch: async (statements: InStatement[]) =>
      decodeResults(
        statements,
        await batchWithRevision(statements, batch, token),
      ),
    execute: wrapExecute(transaction, async (statement, execute) =>
      decodeResult(
        statement,
        await executeWithRevision(statement, execute, batch, token),
      ),
    ),
  });
};

const transactionWithRoundTripGuard = (transaction: Transaction): Transaction =>
  wrapTransactionOperations(
    decodingTransaction(transaction),
    (operation, run) =>
      // Rollback is mandatory cleanup and always runs even when the budget is spent.
      databaseRoundTrip(
        TRANSACTION_OPERATION[operation],
        run,
        operation !== "rollback",
      ),
  );

const guardedClients = new WeakMap<Client, Client>();

/** Wrap a libsql client with round-trip counting, row decoding, and retries. */
export const withRoundTripGuard = (client: Client): Client => {
  if (Reflect.get(client, GUARDED_CLIENT) === true) return client;
  const existing = guardedClients.get(client);
  if (existing) return existing;
  const guarded = proxyMembers(client, {
    [GUARDED_CLIENT]: true,
    batch: async (statements: InStatement[], mode?: TransactionMode) =>
      decodeResults(
        statements,
        await databaseRoundTrip("batch", () =>
          batchWithRevision(
            statements,
            (batch) => client.batch(batch, mode),
            newRevisionToken,
          ),
        ),
      ),
    execute: executeWithTransientRetry(client),
    executeMultiple: (statement: string): Promise<void> =>
      databaseRoundTrip("script", () => client.executeMultiple(statement)),
    migrate: (statements: InStatement[]): Promise<ResultSet[]> =>
      databaseRoundTrip("migration batch", () => client.migrate(statements)),
    sync: () => databaseRoundTrip("replica sync", () => client.sync()),
    transaction: async (mode?: TransactionMode): Promise<Transaction> =>
      transactionWithRoundTripGuard(
        await databaseRoundTrip("transaction begin", () =>
          beginTransaction(client, mode),
        ),
      ),
  });
  // single-assignment-ignore: WeakMap caches guarded wrapper per raw client
  guardedClients.set(client, guarded);
  return guarded;
};

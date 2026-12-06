import type { ResultSet } from "@libsql/client";
import { getDb, setDb } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import type { StatementClient } from "#db/statement-client.ts";
import { proxyMembers } from "#shared/proxy-members.ts";

export type DbCallHooks = {
  /** Take over the statement by returning a promise, or null to forward. */
  execute: (statement: SqlStatement) => Promise<ResultSet> | null;
  /** Observe a batch's statements before they forward. */
  batch: (statements: SqlStatement[], mode?: "write" | "read") => void;
  /** Take the batch over by returning a promise, or null to forward. */
  takeBatch?: (
    statements: SqlStatement[],
    mode?: "write" | "read",
  ) => Promise<ResultSet[]> | null;
};

/** Swap the db client for a proxy that observes or intercepts statements
 *  (including raw boot-path queries); everything else forwards to the real
 *  client. Returns a restore function. */
export const wrapDbClient = (hooks: DbCallHooks): (() => void) => {
  const real = getDb();
  setDb(
    proxyMembers(real, {
      batch: (statements: SqlStatement[], mode?: "write" | "read") => {
        hooks.batch(statements, mode);
        return (
          hooks.takeBatch?.(statements, mode) ?? real.batch(statements, mode)
        );
      },
      execute: (statement: SqlStatement) =>
        hooks.execute(statement) ?? real.execute(statement),
    }),
  );
  return () => setDb(real);
};

/** Report every statement that a transaction runs, whether it runs one at a
 *  time or as a batch. The statements still run. Returns a restore function. */
export const observeTransactions = (
  observe: (statement: SqlStatement) => void,
): (() => void) => {
  const real = getDb();
  setDb(
    proxyMembers(real, {
      transaction: async (
        ...args: Parameters<StatementClient["transaction"]>
      ) => {
        const tx = await real.transaction(...args);
        return proxyMembers(tx, {
          batch: (statements: SqlStatement[]) => {
            for (const statement of statements) observe(statement);
            return tx.batch(statements);
          },
          execute: (statement: SqlStatement) => {
            observe(statement);
            return tx.execute(statement);
          },
        });
      },
    }),
  );
  return () => setDb(real);
};

/** Run one callback immediately before the next database transaction starts. */
export const beforeNextTransaction = (
  before: () => Promise<void>,
): (() => void) => {
  const real = getDb();
  let pending = true;
  setDb(
    proxyMembers(real, {
      transaction: async (
        ...args: Parameters<StatementClient["transaction"]>
      ) => {
        if (pending) {
          pending = false;
          await before();
        }
        return real.transaction(...args);
      },
    }),
  );
  return () => setDb(real);
};

/** Run `run` while `before` runs just ahead of its first transaction, as a
 *  request that loses a race would see it. */
export const racedBy = async <T>(
  before: () => Promise<unknown>,
  run: () => Promise<T>,
): Promise<T> => {
  const restore = beforeNextTransaction(async () => {
    await before();
  });
  try {
    return await run();
  } finally {
    restore();
  }
};

/** Record every statement into `seen` (whitespace collapsed; batches as one
 *  `batch[a | b]` entry). Returns a restore function. */
export const recordQueries = (seen: string[]): (() => void) => {
  const record = (sql: string): void => {
    seen.push(sql.replace(/\s+/g, " "));
  };
  return wrapDbClient({
    batch: (statements) => {
      record(
        `batch[${statements.map((statement) => statement.sql).join(" | ")}]`,
      );
    },
    execute: (statement) => {
      record(statement.sql);
      return null;
    },
  });
};

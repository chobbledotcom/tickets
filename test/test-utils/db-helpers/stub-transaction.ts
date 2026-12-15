import type { Transaction } from "@libsql/client";
import { type Stub, stub } from "@std/testing/mock";
import { execute, getDb } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import type {
  StatementClient,
  StatementTransaction,
} from "#db/statement-client.ts";
import { mapSequential } from "#fp";

/**
 * Replace the guarded client's `transaction` with one that resolves to `tx`,
 * so a test can drive a transaction's begin/commit/rollback deterministically.
 *
 * Accepts a `Partial<Transaction>`: tests pass only the methods they care about,
 * and the one unsafe cast lives here rather than at every call site.
 */
export const stubTransaction = (
  tx: Partial<Transaction>,
): Stub<
  StatementClient,
  Parameters<StatementClient["transaction"]>,
  Promise<StatementTransaction>
> => stub(getDb(), "transaction", () => Promise.resolve(tx as Transaction));

/**
 * A Transaction object for tests that drive begin/commit/rollback by hand —
 * name only the members the exercised path calls. The one unsafe cast lives
 * here, not at every call site.
 */
export const transactionStub = (members: Partial<Transaction>): Transaction =>
  members as Transaction;

/** Run a sequence of raw SQL statements directly for upgrade-safety fixtures. */
export const runSqlStatements = (
  statements: readonly SqlStatement[],
): Promise<unknown[]> => mapSequential(execute)(statements);

/** Commit a competing write before the request opens its transaction. */
export const writeBeforeTransaction = (statement: SqlStatement) => {
  const client = getDb();
  const begin = client.transaction.bind(client);
  return stub(client, "transaction", async (mode) => {
    await execute(statement);
    return begin(mode);
  });
};

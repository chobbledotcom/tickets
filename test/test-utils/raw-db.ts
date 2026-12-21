import type { Client, ResultSet } from "@libsql/client";
import { stub } from "@std/testing/mock";
import { execute, executeBatch, getDb } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import { isReadSql, sqlOf } from "#db/sql-text.ts";
import { withEnv } from "#test-utils/env.ts";

/** The libsql client behind `getDb()`, with the SDK's own text methods. Only
 * for a test that replays SQL text it did not write, such as a wire request.
 * The one unsafe cast lives here. */
export const rawDbClient = (): Client => getDb() as Client;

/** Each replica read sees its first answer. Primary reads see all later writes. */
export const laggingReplica = () => {
  const db = getDb();
  const execute = db.execute.bind(db);
  const batch = db.batch.bind(db);
  const snapshot = new Map<string, ResultSet>();
  const reply = (
    statement: SqlStatement,
    result: ResultSet,
    primary: boolean,
  ) => {
    if (!isReadSql(sqlOf(statement))) return result;
    const key = JSON.stringify(statement);
    const saved = snapshot.get(key);
    if (saved) return primary ? result : saved;
    // single-assignment-ignore: The first read fixes the replica snapshot.
    snapshot.set(key, result);
    return result;
  };

  const scope = new DisposableStack();
  scope.use(withEnv({ DB_URL: "libsql://replica.test" }));
  scope.use(
    stub(db, "execute", async (statement) =>
      reply(statement, await execute(statement), false),
    ),
  );
  scope.use(
    stub(db, "batch", async (statements, mode) => {
      const results = await batch(statements, mode);
      return statements.map((statement, index) =>
        reply(statement, results[index]!, mode !== "read"),
      );
    }),
  );
  return scope;
};

/** Runs one write statement that a test uses to set up or break stored data.
 * The test has no use for the result, so none comes back. */
export const runWrite = async (statement: SqlStatement): Promise<void> => {
  await execute(statement);
};

/** Runs one atomic write batch that a test uses to seed or mutate stored data. */
export const runWriteBatch = async (
  statements: SqlStatement[],
): Promise<void> => {
  await executeBatch(statements);
};

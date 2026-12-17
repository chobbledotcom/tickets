import type { TransactionMode } from "@libsql/client";
import { stub } from "@std/testing/mock";
import { getDb } from "#db/client.ts";
import { withEnv } from "#test-utils/env.ts";

type PoisonedWrite = (body: () => Promise<void>) => Promise<void>;
type SqlStatement = { sql: string };
export type RecordedBatch = {
  mode: TransactionMode | undefined;
  sqls: string[];
};

/** Run `body` with `DB_URL` pointed at a primary host while recording every
 *  `db.batch` call's transaction mode and SQL strings. */
export const recordPrimaryBatches = async (
  body: () => Promise<void>,
): Promise<RecordedBatch[]> => {
  const realBatch = getDb().batch.bind(getDb());
  const calls: RecordedBatch[] = [];
  using _env = withEnv({ DB_URL: "http://primary.example" });
  using _batchStub = stub(
    getDb(),
    "batch",
    (statements: unknown, mode?: TransactionMode) => {
      // single-assignment-ignore: test spy records intercepted batch calls
      calls.push({
        mode,
        sqls: (statements as SqlStatement[]).map(({ sql }) => sql),
      });
      return realBatch(statements as never, mode);
    },
  );
  await body();
  return calls;
};
/**
 * Reject the first batch whose SQL matches `matches`, then delegate every
 * subsequent write to the real client. Intercepts both plain batches
 * (`db.batch`) and transactional batches (`tx.batch` inside `withTransaction`).
 */
export const withPoisonedWrite =
  (matches: (sql: string) => boolean, message: string): PoisonedWrite =>
  async (body: () => Promise<void>): Promise<void> => {
    const db = getDb();
    const realDbBatch = db.batch.bind(db);
    const realTransaction = db.transaction.bind(db);
    let poisoned = true;
    const wrapBatch =
      <Statement extends SqlStatement, Args extends unknown[], Result>(
        delegate: (statements: Statement[], ...rest: Args) => Promise<Result>,
      ) =>
      (statements: Statement[], ...rest: Args): Promise<Result> => {
        const matched = statements.find((statement) => matches(statement.sql));
        if (poisoned && matched) {
          poisoned = false;
          return Promise.reject(new Error(message));
        }
        return delegate(statements, ...rest);
      };
    db.batch = wrapBatch(realDbBatch);
    db.transaction = async (mode?: TransactionMode) => {
      const tx = await realTransaction(mode);
      tx.batch = wrapBatch(tx.batch.bind(tx));
      return tx;
    };
    try {
      await body();
    } finally {
      db.batch = realDbBatch;
      db.transaction = realTransaction;
    }
  };

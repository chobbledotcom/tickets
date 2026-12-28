import type { TransactionMode } from "@libsql/client";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { returnsNext, stub } from "@std/testing/mock";
import {
  executeScript,
  getDb,
  queryAllPrimary,
  queryBatch,
  queryBatchPrimary,
  withTransaction,
} from "#db/client.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { enableQueryLog, N_PLUS_ONE_THRESHOLD } from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import { CONTENT_REVISION_KEY } from "#db/revision-sql.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import { withEnv } from "#test-utils/env.ts";
import { settingsValueOrNull } from "#test-utils/migrations.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

/**
 * Batch execution: the transaction mode routes a batch to a replica ("read")
 * or pins it to the primary ("write" — the read-your-writes guarantee), and a
 * logged batch records one shared round-trip window per statement.
 */
describeWithEnv("db > client batch", { db: true }, () => {
  /** Run `batch` with a stubbed client and return the modes it was given. */
  const captureBatchModes = async (
    batch: (stmts: SqlStatement[]) => Promise<unknown>,
  ): Promise<string[]> => {
    const modes: string[] = [];
    {
      using _batchStub = stub(
        getDb(),
        "batch",
        (_stmts: unknown, mode?: TransactionMode) => {
          modes.push(mode ?? "");
          return Promise.resolve([emptyResultSet()]);
        },
      );
      await batch([sql`SELECT 1`]);
    }
    return modes;
  };

  it("queryBatch runs its statements in read mode", async () => {
    // "read" mode lets Turso serve the batch from a replica; anything else
    // would needlessly pin read-only batches to the primary.
    expect(await captureBatchModes(queryBatch)).toEqual(["read"]);
  });

  it("queryBatch does not count batched statements as separate N+1 reads", async () => {
    await withRequestContext(async () => {
      const statements = Array.from(
        { length: N_PLUS_ONE_THRESHOLD + 1 },
        (_, index) => sql`SELECT ${index + 1}`,
      );
      expect(await queryBatch(statements)).toHaveLength(statements.length);
    });
  });

  it("queryBatch rejects identical SQL and args inside one batch", async () => {
    await expect(queryBatch([sql`SELECT 1`, sql`SELECT 1`])).rejects.toThrow(
      "Read-only batch received duplicate statement: SELECT 1",
    );
    await expect(
      queryBatchPrimary([sql`SELECT ${1}`, sql`SELECT ${1}`]),
    ).rejects.toThrow(
      "Read-only batch received duplicate statement: SELECT ?1",
    );
  });

  it("transaction batches commit string statements together", async () => {
    await withTransaction(async (tx) => {
      await tx.batch([
        sql`CREATE TABLE transaction_batch_test (value TEXT NOT NULL)`,
        sql`INSERT INTO transaction_batch_test (value) VALUES ('saved')`,
      ]);
    });

    const result = await getDb().execute(
      sql`SELECT value FROM transaction_batch_test`,
    );
    expect(result.rows.map(({ value }) => String(value))).toEqual(["saved"]);
  });

  it("transaction batches track every statement in one shared window", async () => {
    await withRequestContext(async () => {
      enableQueryLog();
      await withTransaction(async (tx) => {
        await tx.batch([
          sql`CREATE TABLE tracked_transaction_batch (value TEXT NOT NULL)`,
          sql`INSERT INTO tracked_transaction_batch (value) VALUES ('saved')`,
        ]);
      });

      const entries = getQueryLog();
      expect(entries.map(({ sql }) => sql)).toEqual([
        "CREATE TABLE tracked_transaction_batch (value TEXT NOT NULL)",
        "INSERT INTO tracked_transaction_batch (value) VALUES ('saved')",
      ]);
      expect(entries[1]!.startedAtMs).toBe(entries[0]!.startedAtMs);
      expect(entries[1]!.durationMs).toBe(entries[0]!.durationMs);
    });
  });

  it("queryBatchPrimary runs its statements in write mode", async () => {
    // "write" mode is the read-your-writes guarantee: Turso always serves it
    // from the primary, so a just-committed row is visible.
    expect(await captureBatchModes(queryBatchPrimary)).toEqual(["write"]);
  });

  it("queryAllPrimary pins its one statement to the primary", async () => {
    // The plural of queryOnePrimary carries the same promise: read-your-writes,
    // so it must never be answered by a replica that lags behind the write.
    expect(
      await captureBatchModes(([statement]) => queryAllPrimary(statement!)),
    ).toEqual(["write"]);
  });

  it("a :memory: database reads through in read mode even for primary reads", async () => {
    // A local in-memory database has no replica to lag, so pinning its reads
    // to "write" mode would only take a needless lock.
    using _env = withEnv({ DB_URL: ":memory:" });
    expect(
      await runWithPrimaryReads(() => captureBatchModes(queryBatch)),
    ).toEqual(["read"]);
  });

  it("batch query-log entries record the shared window's start and elapsed", async () => {
    await withRequestContext(async () => {
      enableQueryLog();
      {
        using _batchStub = stub(getDb(), "batch", () =>
          Promise.resolve([emptyResultSet()]),
        );
        // Pin the clock: start 1000, end 1007 → elapsed must be the 7ms
        // difference (a ratio regression would record ~1.007). Extra readings
        // absorb any stray fire-and-forget timing calls.
        using _nowStub = stub(
          performance,
          "now",
          returnsNext([1000, 1007, 9999, 9999, 9999, 9999]),
        );
        await queryBatch([sql`SELECT 1`]);
      }
      const [entry] = getQueryLog();
      expect(entry!.sql).toBe("SELECT 1");
      expect(entry!.startedAtMs).toBe(1000);
      expect(entry!.durationMs).toBe(7);
    });
  });

  const revision = () => settingsValueOrNull(CONTENT_REVISION_KEY);

  const addTask = sql`INSERT INTO maintenance_tasks (name, next_run_at)
    VALUES ('revision-test', 0) RETURNING rowid AS id`;
  const clearTask = sql`DELETE FROM maintenance_tasks WHERE name = 'revision-test'`;

  it("changes the revision for saved rows, not primary reads or empty maintenance passes", async () => {
    const db = getDb();
    const cacheVersion = sql`SELECT value FROM settings WHERE key = 'settings_version'`;
    const oldCacheVersion = await queryAllPrimary(cacheVersion);
    const before = await revision();
    await withTransaction((tx) => tx.execute(sql`SELECT 1`));
    await db.execute(clearTask);
    await db.batch([sql`SELECT 2`, clearTask], "write");
    expect(await revision()).toBe(before);

    const inserted =
      await db.execute(sql`INSERT INTO maintenance_tasks (name, next_run_at)
      VALUES ('revision-test', 0)`);
    expect(inserted.rowsAffected).toBe(1);
    expect(
      await queryAllPrimary(
        sql`SELECT rowid AS id FROM maintenance_tasks WHERE name = 'revision-test'`,
      ),
    ).toEqual([{ id: Number(inserted.lastInsertRowid) }]);
    const insertedRevision = await revision();
    expect(insertedRevision).not.toBe(before);

    const results = await db.batch(
      [
        clearTask,
        addTask,
        sql`SELECT changes() AS n, last_insert_rowid() AS id`,
      ],
      "write",
    );
    const id = results[1]!.rows[0]!.id;
    expect(results.map((result) => result.rows)).toEqual([
      [],
      [{ id }],
      [{ id, n: 1 }],
    ]);
    const batchedRevision = await revision();
    expect(batchedRevision).not.toBe(insertedRevision);
    const noopLastResults = await db.batch(
      [
        clearTask,
        sql`DELETE FROM maintenance_tasks WHERE name = 'missing-revision-task'`,
      ],
      "write",
    );
    expect(noopLastResults.map((result) => result.rowsAffected)).toEqual([
      1, 0,
    ]);
    const afterZeroLastWrite = await revision();
    expect(afterZeroLastWrite).not.toBe(batchedRevision);
    await db.execute(addTask);
    const beforeCteDelete = await revision();
    await db.execute(sql`/* maintenance */ WITH due AS (SELECT 'revision-test' AS name)
      DELETE FROM maintenance_tasks WHERE name IN (SELECT name FROM due)`);
    expect(await revision()).not.toBe(beforeCteDelete);
    expect(await queryAllPrimary(cacheVersion)).toEqual(oldCacheVersion);
  });

  it("refuses row-writing DML statements in executeScript", async () => {
    const { executeScript } = await import("#db/client.ts");
    await expect(
      executeScript([
        sql`DELETE FROM maintenance_tasks WHERE name = 'revision-test'`,
      ]),
    ).rejects.toThrow("A script statement cannot write rows");
  });

  it("publishes one revision per transaction and none on rollback", async () => {
    const before = await revision();
    const committed = await withTransaction(async (tx) => {
      await tx.execute(addTask);
      const first = await tx.execute(
        sql`SELECT value FROM settings WHERE key = ${CONTENT_REVISION_KEY}`,
      );
      await tx.batch([clearTask, addTask]);
      return first.rows[0]?.value;
    });
    expect(committed).not.toBe(before);
    expect(await revision()).toBe(committed);

    await expect(
      withTransaction(async (tx) => {
        await tx.execute(clearTask);
        throw new Error("Cancel the maintenance change");
      }),
    ).rejects.toThrow("Cancel the maintenance change");
    await expect(
      getDb().batch([clearTask, addTask, addTask], "write"),
    ).rejects.toThrow("UNIQUE");

    expect(await revision()).toBe(committed);
    expect(
      await queryAllPrimary(
        sql`SELECT name FROM maintenance_tasks WHERE name = 'revision-test'`,
      ),
    ).toEqual([{ name: "revision-test" }]);
  });

  it("executeScript refuses a statement that binds values", async () => {
    // A script carries its statements as one text, so a bound value has no
    // slot to land in. The refusal must arrive before any script runs.
    await expect(
      executeScript([sql`SELECT 1`, sql`SELECT ${2}`]),
    ).rejects.toThrow("A script statement cannot bind values: SELECT ?1");
  });
});

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import {
  execute,
  executeBatch,
  executeBatchWithResults,
  queryBatch,
  queryBatchPrimary,
  setDb,
  withTransaction,
} from "#db/client.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { sql } from "#db/sql.ts";
import {
  getSubrequestUsage,
  runWithSubrequestBudget,
} from "#shared/subrequest-budget.ts";
import { withEnv } from "#test-utils/env.ts";
import { hranaTestDatabase, hranaTestSqlite } from "#test-utils/hrana.ts";
import { withVirtualBackoff } from "#test-utils/virtual-time.ts";

describe("primary pipeline budget and retries", () => {
  afterEach(() => setDb(null));

  for (const scoped of [false, true]) {
    it(`charges one call for ${scoped ? "scoped" : "explicit"} primary reads`, async () => {
      using _env = withEnv({ DB_URL: "libsql://pipeline.test" });
      using remote = hranaTestDatabase();
      setDb(remote.client);
      await runWithSubrequestBudget(async () => {
        const statements = [sql`SELECT 1`];
        const rows = await (scoped
          ? runWithPrimaryReads(() => queryBatch(statements))
          : queryBatchPrimary(statements));
        expect(rows).toHaveLength(1);
        expect(getSubrequestUsage()).toEqual({
          database: 1,
          external: 0,
          total: 1,
        });
      });
      expect(remote.requests).toEqual([
        ["BEGIN IMMEDIATE", "batch", "COMMIT", "close"],
      ]);
    });
  }

  for (const status of [421, 502, 503, 504]) {
    it(`retries the whole primary read after HTTP ${status}`, async () => {
      let attempts = 0;
      using remote = hranaTestDatabase({
        reply: (body) =>
          ++attempts === 1
            ? new Response(null, { status })
            : Response.json(body),
      });
      setDb(remote.client);
      await runWithSubrequestBudget(async () => {
        const results = await withVirtualBackoff(() =>
          queryBatchPrimary([sql`SELECT 1`]),
        );
        expect(results).toHaveLength(1);
        expect(getSubrequestUsage()).toEqual({
          database: 2,
          external: 0,
          total: 2,
        });
      });
      expect(remote.requests).toHaveLength(2);
    });
  }

  it("sends each write and its revision in one HTTP request", async () => {
    using remote = hranaTestSqlite();
    await remote.local.batch([
      sql`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)`,
      sql`INSERT INTO settings VALUES ('content_revision', 'initial')`,
      sql`CREATE TABLE counters (n INTEGER)`,
    ]);
    setDb(remote.client);
    const revision = async () => {
      const result = await remote.local.execute(
        sql`SELECT value FROM settings WHERE key = 'content_revision'`,
      );
      return result.rows[0]!.value;
    };
    const increment = sql`UPDATE counters SET n = n + 1 RETURNING n`;
    const double = sql`UPDATE counters SET n = n * 2 RETURNING n`;
    await runWithSubrequestBudget(async () => {
      const inserted = await execute(
        sql`INSERT INTO counters VALUES (1) RETURNING n`,
      );
      expect(inserted.rows).toEqual([{ n: 1 }]);
      expect(getSubrequestUsage().database).toBe(1);
      const single = await revision();
      expect(single).not.toBe("initial");

      const results = await executeBatchWithResults([increment, double]);
      expect(results.map(({ rows }) => rows)).toEqual([[{ n: 2 }], [{ n: 4 }]]);
      expect(getSubrequestUsage().database).toBe(2);
      const batch = await revision();
      expect(batch).not.toBe(single);

      const token = await withTransaction(async (tx) => {
        expect((await tx.execute(increment)).rows).toEqual([{ n: 5 }]);
        const first = await revision();
        expect(first).not.toBe(batch);
        const changed = await tx.batch([double, increment]);
        expect(changed.map(({ rows }) => rows)).toEqual([
          [{ n: 10 }],
          [{ n: 11 }],
        ]);
        return first;
      });
      expect(await revision()).toBe(token);
      expect(getSubrequestUsage().database).toBe(6);
    });

    // The SDK sends BEGIN with the first transaction batch.
    expect(
      remote.requests.map((ops) => ops.filter((op) => op !== "store_sql")),
    ).toEqual([
      ["batch", "close"],
      ["batch", "close"],
      ["batch"],
      ["batch"],
      ["COMMIT", "close"],
    ]);
  });

  it("does not replay a native write after an upstream failure", async () => {
    using remote = hranaTestDatabase({
      reply: () => new Response(null, { status: 503 }),
    });
    setDb(remote.client);
    await expect(
      executeBatch([sql`INSERT INTO listings VALUES (1)`]),
    ).rejects.toMatchObject({ code: "SERVER_ERROR" });
    expect(remote.requests).toHaveLength(1);
    expect(
      remote.requests[0]!.filter((request) => request !== "store_sql"),
    ).toEqual(["batch", "close"]);
  });
});

import type { Client, Transaction } from "@libsql/client";
import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import { assertSpyCalls, spy } from "@std/testing/mock";
import { DatabaseBusyError } from "#db/busy-error.ts";
import { execute, queryOne, setDb, withTransaction } from "#db/client.ts";
import {
  enableQueryLog,
  setN1GuardNotifyOnly,
  TRANSACTION_ROUNDTRIP_THRESHOLD,
} from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import { sql } from "#db/sql.ts";
import { registerTableInvalidation } from "#shared/cache-registry.ts";
import { setupTransactionalTestDb } from "#test-utils/db.ts";
import { stubClient } from "#test-utils/db-helpers/result-set.ts";
import { transactionStub } from "#test-utils/db-helpers/stub-transaction.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { withVirtualBackoff } from "#test-utils/virtual-time.ts";

const withFileDb = async (run: () => Promise<void>): Promise<void> => {
  const cleanup = await setupTransactionalTestDb();
  try {
    await execute(sql`CREATE TABLE t (x INTEGER)`);
    await run();
  } finally {
    await cleanup();
  }
};

const count = async (): Promise<number> => {
  const row = await queryOne<{ n: number }>(sql`SELECT COUNT(*) AS n FROM t`);
  return row!.n;
};

describe("withTransaction", () => {
  // A file that boots the app switches the guard to notify-only for the rest
  // of the shared isolate; the budget tests need the default throw mode.
  beforeEach(() => setN1GuardNotifyOnly(null));

  it("commits all writes on success", async () => {
    await withFileDb(async () => {
      await withTransaction(async (tx) => {
        await tx.execute(sql`INSERT INTO t VALUES (1)`);
        await tx.execute(sql`INSERT INTO t VALUES (2)`);
      });
      expect(await count()).toBe(2);
    });
  });

  it("tracks transactional statements for the query log / N+1 guard", async () => {
    await withFileDb(async () => {
      const log = await withRequestContext(async () => {
        enableQueryLog();
        await withTransaction(async (tx) => {
          await tx.execute(sql`INSERT INTO t VALUES (1)`);
          await tx.execute(sql`SELECT COUNT(*) AS n FROM t`);
        });
        return getQueryLog();
      });
      const sqls = log.map((entry) => entry.sql);
      assertArrayIncludes(sqls, ["INSERT INTO t VALUES (1)"]);
      assertArrayIncludes(sqls, ["SELECT COUNT(*) AS n FROM t"]);
    });
  });

  it("allows a transaction holding exactly the threshold of statements", async () => {
    // Boundary of the round-trip guard: exactly THRESHOLD statements is fine —
    // the counter must start at zero, or the guard would trip one early.
    await withFileDb(async () => {
      await withRequestContext(async () => {
        await withTransaction(async (tx) => {
          for (let i = 0; i < TRANSACTION_ROUNDTRIP_THRESHOLD; i++) {
            await tx.execute(sql`INSERT INTO t VALUES (1)`);
          }
        });
      });
      expect(await count()).toBe(TRANSACTION_ROUNDTRIP_THRESHOLD);
    });
  });

  it("trips the round-trip guard when a transaction holds too many statements", async () => {
    // A chatty interactive transaction (many sequential round-trips holding the
    // write lock) is the "Transaction timed-out" shape; the guard fails it loudly
    // in dev/test so it gets restructured into a batch.
    setN1GuardNotifyOnly(false);
    try {
      await withFileDb(async () => {
        await expect(
          withRequestContext(async () => {
            await withTransaction(async (tx) => {
              for (let i = 0; i <= TRANSACTION_ROUNDTRIP_THRESHOLD; i++) {
                await tx.execute(sql`INSERT INTO t VALUES (1)`);
              }
            });
          }),
        ).rejects.toThrow(/Interactive transaction too chatty/);
      });
    } finally {
      setN1GuardNotifyOnly(null);
    }
  });

  it("fires cache invalidation for each written statement after the commit", async () => {
    await withFileDb(async () => {
      let fired = 0;
      const unregister = registerTableInvalidation(["t"], () => {
        fired++;
      });
      try {
        await withTransaction(async (tx) => {
          await tx.execute(sql`INSERT INTO t VALUES (1)`);
          await tx.execute(sql`INSERT INTO t VALUES (2)`);
          // Invalidation must wait for the commit — a write that has not
          // landed yet must not clear caches.
          expect(fired).toBe(0);
        });
        expect(fired).toBe(2);
      } finally {
        unregister();
      }
    });
  });

  it("a failed transaction does not poison the queue for the next one", async () => {
    // Each transaction waits for the previous one however it settled; the
    // predecessor's failure is its own caller's concern and must not reject
    // (or block) the transaction queued behind it.
    await withFileDb(async () => {
      await withTransaction(() => Promise.reject(new Error("boom"))).catch(
        () => undefined,
      );
      const result = await withTransaction(async (tx) => {
        await tx.execute(sql`INSERT INTO t VALUES (1)`);
        return "ok";
      });
      expect(result).toBe("ok");
      expect(await count()).toBe(1);
    });
  });

  it("rolls back every write on error, then rethrows", async () => {
    await withFileDb(async () => {
      let message = "";
      try {
        await withTransaction(async (tx) => {
          await tx.execute(sql`INSERT INTO t VALUES (1)`);
          throw new Error("boom");
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe("boom");
      expect(await count()).toBe(0);
    });
  });

  it("rolls back the write and reports the failed revision statement", async () => {
    await withFileDb(async () => {
      await execute(sql`CREATE TRIGGER refuse_revision BEFORE UPDATE ON settings
        BEGIN SELECT RAISE(ABORT, 'revision refused'); END`);
      await expect(
        withTransaction((tx) => tx.execute(sql`INSERT INTO t VALUES (1)`)),
      ).rejects.toMatchObject({
        cause: { message: "revision refused" },
        code: "SQLITE_CONSTRAINT",
        statementIndex: 1,
      });
      expect(await count()).toBe(0);
    });
  });
});

/**
 * The write lock is acquired with a bounded retry so concurrent writers
 * serialize rather than failing the loser; a database that stays locked surfaces
 * as DatabaseBusyError. These cases drive the contention paths with a stub client
 * (no real lock needed) so they're deterministic.
 */
describe("withTransaction lock contention", () => {
  const busy = (): Error => new Error("SQLITE_BUSY: database is locked");
  const fakeTx = (overrides: Partial<Transaction> = {}): Transaction =>
    transactionStub({
      batch: () => {
        throw new Error("Lock tests must not send SQL statements");
      },
      commit: () => Promise.resolve(),
      rollback: () => Promise.resolve(),
      ...overrides,
    });
  const clientWith = (transaction: () => Promise<Transaction>): Client =>
    stubClient({ transaction });

  it("retries a briefly-locked write lock, then succeeds", async () => {
    let calls = 0;
    setDb(
      clientWith(() => {
        calls++;
        return calls === 1 ? Promise.reject(busy()) : Promise.resolve(fakeTx());
      }),
    );
    try {
      expect(
        await withVirtualBackoff(() => withTransaction(async () => "ok")),
      ).toBe("ok");
      expect(calls).toBe(2);
    } finally {
      setDb(null);
    }
  });

  it("rethrows a non-lock error without retrying", async () => {
    let calls = 0;
    setDb(
      clientWith(() => {
        calls++;
        return Promise.reject(new Error("boom"));
      }),
    );
    try {
      let message = "";
      try {
        await withTransaction(async () => "x");
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe("boom");
      expect(calls).toBe(1);
    } finally {
      setDb(null);
    }
  });

  it("gives up as DatabaseBusyError when the lock never frees", async () => {
    setDb(clientWith(() => Promise.reject(busy())));
    try {
      let error: unknown;
      try {
        await withVirtualBackoff(() => withTransaction(async () => "x"));
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(DatabaseBusyError);
    } finally {
      setDb(null);
    }
  });

  it("surfaces the original error when the rollback also fails", async () => {
    // A failed commit leaves the transaction in a state where rollback can itself
    // throw; that failure is swallowed so the real cause (here the commit error)
    // is what propagates — and what the retry/give-up logic keys off.
    const commitError = new Error("commit boom");
    const rollback = spy(() => Promise.reject(new Error("rollback boom")));
    const tx = fakeTx({
      commit: () => Promise.reject(commitError),
      rollback,
    });
    setDb(clientWith(() => Promise.resolve(tx)));
    try {
      await expect(withTransaction(async () => "x")).rejects.toBe(commitError);
      assertSpyCalls(rollback, 1);
    } finally {
      setDb(null);
    }
  });
});

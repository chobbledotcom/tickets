import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { getDb } from "#db/client.ts";
import { MIGRATION_IDS } from "#db/migrations/registry.ts";
import {
  initDb,
  invalidateInitDbCache,
  LATEST_UPDATE,
  rebuildWipedSchema,
  resetDatabase,
  SCHEMA_HASH,
} from "#db/migrations.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { runWithSubrequestBudget } from "#shared/subrequest-budget.ts";
import { setBuildCommitForTest } from "#shared/update.ts";
import {
  markCurrentSchemaMigrationPending,
  markMigrationsForRerun,
} from "#test-utils/db/migration-test-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { debugMessages, useDebugLogSpy } from "#test-utils/debug-log.ts";
import { stubNtfyFetch } from "#test-utils/fetch-stub.ts";
import {
  appliedMigrationIds,
  settingsValueOrNull,
  tableExists,
} from "#test-utils/migrations.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { invalidateTestDbCache } from "#test-utils/test-state.ts";

describeWithEnv(
  "db > migrations > boot messages and batching",
  { db: true },
  () => {
    const debugSpy = useDebugLogSpy();

    const debugLines = (): string[] => debugMessages(debugSpy()).map(String);

    /** Leave one marker as this build's and stale the other, so only a
     *  database matching on BOTH counts can read as up to date. */
    const staleOneMarker = async (
      staleKey: string,
      freshKey: string,
      freshValue: string,
    ): Promise<void> => {
      await getDb().batch(
        [
          sql`UPDATE settings SET value = 'stale' WHERE key = ${staleKey}`,
          sql`UPDATE settings SET value = ${freshValue} WHERE key = ${freshKey}`,
        ],
        "write",
      );
      invalidateInitDbCache();
    };

    test("a marker that matches only halfway still needs work", async () => {
      // The update marker is this build's, but the schema hash is not: the
      // database is not up to date, so the boot must repair the markers.
      await staleOneMarker("db_schema_hash", "latest_db_update", LATEST_UPDATE);

      await initDb();

      expect(await settingsValueOrNull("db_schema_hash")).toBe(SCHEMA_HASH);
    });

    test("a migration completed before lock acquisition releases the unused lock", async () => {
      await getDb().execute(
        sql`UPDATE settings SET value = 'stale' WHERE key = 'db_schema_hash'`,
      );
      invalidateInitDbCache();

      const client = getDb();
      const execute = client.execute.bind(client);
      let completedElsewhere = false;
      using _execute = stub(
        client,
        "execute",
        async (statement: SqlStatement) => {
          if (!completedElsewhere && bootStep(statement) === "lock") {
            completedElsewhere = true;
            await client.batch(
              [
                sql`UPDATE settings SET value = ${SCHEMA_HASH} WHERE key = 'db_schema_hash'`,
              ],
              "write",
            );
          }
          return await execute(statement);
        },
      );

      await initDb();

      expect(completedElsewhere).toBe(true);
      expect(await settingsValueOrNull("migration_lock")).toBeNull();
      expect(await settingsValueOrNull("db_schema_hash")).toBe(SCHEMA_HASH);
    });

    test("the other half-matching marker needs work too", async () => {
      await staleOneMarker("latest_db_update", "db_schema_hash", SCHEMA_HASH);

      await initDb();

      expect(await settingsValueOrNull("latest_db_update")).toBe(LATEST_UPDATE);
    });

    test("a single outstanding migration is run, not assumed applied", async () => {
      await markCurrentSchemaMigrationPending();
      await getDb().execute(
        sql`UPDATE settings SET value = 'stale' WHERE key = 'db_schema_hash'`,
      );
      invalidateInitDbCache();

      await initDb();

      expect(await appliedMigrationIds()).toEqual([...MIGRATION_IDS].sort());
      assertArrayIncludes(debugLines(), [
        "[Migration] Updating version marker...",
      ]);
    });

    test("a fresh database says it is starting from the current schema", async () => {
      await resetDatabase();
      invalidateTestDbCache();

      await initDb({ allowMissingSettings: true });

      assertArrayIncludes(debugLines(), [
        "[Migration] Initializing fresh database from current schema",
      ]);
    });

    test("outside a request, the build's own commit is stored before boot returns", async () => {
      await resetDatabase();
      invalidateTestDbCache();
      setBuildCommitForTest("abc1234");
      try {
        await initDb({ allowMissingSettings: true });

        // Nothing else waits for this write, so boot must not return early.
        expect(await settingsValueOrNull("current_script_commit")).toBe(
          "abc1234",
        );
      } finally {
        setBuildCommitForTest(null);
      }
    });

    test("a rebuild after a wipe says so", async () => {
      await resetDatabase();
      invalidateTestDbCache();

      await rebuildWipedSchema();
      // Restore the shared database before asserting, so a failed assertion
      // does not leave the tests after this one on a half-built schema.
      await initDb();

      assertArrayIncludes(debugLines(), [
        "[Migration] Rebuilding wiped database from current schema",
      ]);
    });

    test("migrations are batched across requests when the request budget applies", async () => {
      await markMigrationsForRerun();

      try {
        // A real request: subrequest budget plus query log. The backlog is far
        // more than one request's budget, so a bounded batch runs and the boot
        // asks to continue on the next request.
        await runWithSubrequestBudget(() =>
          withRequestContext(async () => {
            await expect(initDb()).rejects.toThrow(
              "Database update is continuing on the next request.",
            );
          }),
        );

        // Some migrations ran, but not the whole backlog — the budget bounded
        // the batch, and how many fit is what drives it, not a fixed count.
        const recorded = (await appliedMigrationIds()).length;
        expect(recorded).toBeGreaterThan(0);
        expect(recorded).toBeLessThan(MIGRATION_IDS.length);
        expect(
          debugLines().some((line) =>
            /Recorded \d+ migrations; continuing on the next request/.test(
              line,
            ),
          ),
        ).toBe(true);
      } finally {
        // Leave the database fully migrated for the tests that follow. Outside a
        // request budget the whole backlog runs in one pass.
        invalidateInitDbCache();
        await markMigrationsForRerun();
        await initDb();
      }
    });

    /** Hold a fresh migration lock, boot with the given DB_URL, and report
     *  every ntfy body the failed boot sent. */
    const bootWithLockHeld = async (
      dbUrl: string | undefined,
    ): Promise<{ bodies: string[]; error: unknown }> => {
      const { fetchStub, restore } = stubNtfyFetch({ DB_URL: dbUrl });
      using _env = restore;
      using _fetch = fetchStub;
      try {
        await getDb().batch(
          [
            sql`UPDATE settings SET value = 'stale' WHERE key = 'db_schema_hash'`,
            sql`INSERT INTO settings (key, value) VALUES (${"migration_lock"}, ${new Date().toISOString()})`,
          ],
          "write",
        );
        invalidateInitDbCache();

        const error = await initDb().catch((caught: unknown) => caught);
        return {
          bodies: fetchStub.calls.map((call) =>
            String((call.args[1] as { body?: string })?.body),
          ),
          error,
        };
      } finally {
        await getDb().batch(
          [
            sql`DELETE FROM settings WHERE key = 'migration_lock'`,
            sql`UPDATE settings SET value = ${SCHEMA_HASH} WHERE key = 'db_schema_hash'`,
          ],
          "write",
        );
        invalidateInitDbCache();
      }
    };

    test("a held lock says so, and how long it is honoured", async () => {
      const { error } = await bootWithLockHeld(undefined);

      assertStringIncludes(
        String(error),
        "Database migration is already in progress (migration_lock held).",
      );
      assertStringIncludes(
        String(error),
        "reclaimed automatically after 2 minutes",
      );
    });

    test("a held lock names an unset database as unknown", async () => {
      const { bodies } = await bootWithLockHeld(undefined);

      expect(
        bodies.some((body) => body.endsWith("E_DB_MIGRATION_LOCK unknown")),
      ).toBe(true);
    });

    test("a held lock reports a blank database name as blank", async () => {
      // An empty DB_URL is a real, if odd, setting — it is not missing, so it
      // is not reported as "unknown".
      const { bodies } = await bootWithLockHeld("");

      expect(bodies.some((body) => body.endsWith("E_DB_MIGRATION_LOCK "))).toBe(
        true,
      );
    });

    /** Which boot step a statement belongs to, by the SQL it starts with. */
    const bootStep = (statement: SqlStatement): "lock" | "probe" | "other" => {
      const sql = statement.sql;
      if (sql.startsWith("SELECT key, value FROM settings")) return "probe";
      return sql.startsWith("INSERT INTO settings") ? "lock" : "other";
    };

    /** Report a missing settings table for this many probes and lock writes,
     *  then let the rest through — so boot takes the tolerated lease and its
     *  second look finds a table another request has since created. */
    const hideSettings = (probes: number, locks: number) => {
      const leftToHide = { lock: locks, probe: probes };
      const client = getDb();
      const execute = client.execute.bind(client);
      return stub(client, "execute", (statement: SqlStatement) => {
        const step = bootStep(statement);
        if (step !== "other" && leftToHide[step] > 0) {
          leftToHide[step] -= 1;
          return Promise.reject(new Error("no such table: settings"));
        }
        return execute(statement);
      });
    };

    test("a lock taken before the settings table existed is taken again for real", async () => {
      await markMigrationsForRerun();
      using _execute = hideSettings(1, 1);

      // Without a real lease, recording the migrations would be refused as
      // somebody else's migration and the database would stay out of date.
      await initDb({ allowMissingSettings: true });

      expect(await settingsValueOrNull("db_schema_hash")).toBe(SCHEMA_HASH);
      expect(await appliedMigrationIds()).toEqual([...MIGRATION_IDS].sort());
    });

    test("losing the race for that second lock refuses before migrating", async () => {
      await markMigrationsForRerun();
      // The request that created the table is still holding the lock.
      const otherLease = new Date(Date.now() - 30_000).toISOString();
      await getDb().execute(
        sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${"migration_lock"}, ${otherLease})`,
      );
      const { fetchStub, restore } = stubNtfyFetch({});
      try {
        using _env = restore;
        using _fetch = fetchStub;
        using _execute = hideSettings(1, 1);

        await expect(initDb({ allowMissingSettings: true })).rejects.toThrow(
          "Database migration is already in progress",
        );

        // The other request keeps its lease, and nothing was migrated past it.
        expect(await settingsValueOrNull("migration_lock")).toBe(otherLease);
        expect(await settingsValueOrNull("db_schema_hash")).toBe("stale");
      } finally {
        await getDb().execute(
          sql`DELETE FROM settings WHERE key = 'migration_lock'`,
        );
        invalidateInitDbCache();
        await initDb();
      }
    });

    test("taking that lock again is not allowed to shrug off a missing table", async () => {
      await markMigrationsForRerun();
      try {
        using _execute = hideSettings(1, 2);

        // The table was there a moment ago, so it cannot be missing now. Only
        // setup and restore may carry on without a lock, and this is neither.
        await expect(initDb({ allowMissingSettings: true })).rejects.toThrow(
          "no such table: settings",
        );
      } finally {
        // Leave the database fully migrated for the tests that follow.
        invalidateInitDbCache();
        await initDb();
      }
    });

    test("one missing marker is a database to update, not a blank one", async () => {
      // Only one of the two markers is gone: the database has been set up, so
      // the boot must repair it rather than treat it as uninitialized.
      await getDb().execute(
        sql`DELETE FROM settings WHERE key = 'db_schema_hash'`,
      );
      invalidateInitDbCache();

      await initDb();

      expect(await settingsValueOrNull("db_schema_hash")).toBe(SCHEMA_HASH);
      expect(await settingsValueOrNull("latest_db_update")).toBe(LATEST_UPDATE);
    });

    test("initDb stores latest_db_update, db_schema_hash, and named migration history", async () => {
      expect(await settingsValueOrNull("latest_db_update")).toBe(LATEST_UPDATE);
      expect(await settingsValueOrNull("db_schema_hash")).toBe(SCHEMA_HASH);
      expect(await appliedMigrationIds()).toEqual([...MIGRATION_IDS].sort());
    });

    test("initDb baselines current databases without schema_migrations", async () => {
      await getDb().execute(sql`DROP TABLE schema_migrations`);
      invalidateInitDbCache();

      await initDb();

      expect(await tableExists("schema_migrations")).toBe(true);
      expect(await appliedMigrationIds()).toEqual([...MIGRATION_IDS].sort());
    });

    test("initDb bails early when database is up to date", async () => {
      const startTime = performance.now();
      await initDb();
      expect(performance.now() - startTime).toBeLessThan(100);
    });

    const assertLegacyObjectDropped = async (
      type: string,
      name: string,
      createSql: SqlStatement,
    ): Promise<void> => {
      await getDb().execute(createSql);
      const countObjects = async () =>
        (
          await getDb().execute(
            sql`SELECT name FROM sqlite_master WHERE type = ${type} AND name = ${name}`,
          )
        ).rows.length;
      expect(await countObjects()).toBe(1);
      await getDb().execute(
        sql`UPDATE settings SET value = 'stale' WHERE key = 'db_schema_hash'`,
      );
      await markCurrentSchemaMigrationPending();
      await initDb();
      expect(await countObjects()).toBe(0);
    };

    test("named legacy migration drops legacy indexes not in declarative schema", () =>
      assertLegacyObjectDropped(
        "index",
        "idx_attendees_legacy_created",
        sql`CREATE INDEX IF NOT EXISTS idx_attendees_legacy_created ON attendees(created)`,
      ));

    test("named legacy migration drops legacy triggers not in declarative schema", () =>
      assertLegacyObjectDropped(
        "trigger",
        "trg_legacy_noop",
        sql`CREATE TRIGGER IF NOT EXISTS trg_legacy_noop
         AFTER INSERT ON attendees
         FOR EACH ROW BEGIN SELECT 1; END`,
      ));

    test("initDb runs no queries once the client is confirmed ready", async () => {
      await initDb();
      using executeStub = stub(getDb(), "execute", () =>
        Promise.reject(new Error("query after database confirmed ready")),
      );
      await initDb();
      expect(executeStub.calls.length).toBe(0);
    });

    test("initDb retries after a failed attempt instead of caching the failure", async () => {
      invalidateInitDbCache();
      {
        using _failing = stub(getDb(), "execute", () =>
          Promise.reject(new Error("transient outage")),
        );
        await expect(initDb()).rejects.toThrow("transient outage");
      }
      // Same client, no explicit invalidation: the failure must not have
      // been cached, so this call re-checks and succeeds.
      await initDb();
      using readyStub = stub(getDb(), "execute", () =>
        Promise.reject(new Error("query after database confirmed ready")),
      );
      await initDb();
      expect(readyStub.calls.length).toBe(0);
    });
  },
);

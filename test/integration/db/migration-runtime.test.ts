import type { InStatement, TransactionMode } from "@libsql/client";
import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { executeBatch, getDb } from "#db/client.ts";
import { loadMigrations } from "#db/migrations/context.ts";
import { MigrationInProgressError } from "#db/migrations/errors.ts";
import { baselineCurrentSchemaIfNeeded } from "#db/migrations/runner.ts";
import {
  DB_SCHEMA_HASH_KEY,
  LATEST_DB_UPDATE_KEY,
  MIGRATION_LOCK_KEY,
  SCHEMA_MIGRATIONS_TABLE,
} from "#db/migrations/schema/version.ts";
import {
  fullSchemaCreateStatements,
  verifyCurrentAppSchema,
} from "#db/migrations/schema-sync.ts";
import {
  initDb,
  invalidateInitDbCache,
  rebuildWipedSchema,
  resetDatabase,
  SCHEMA_HASH,
  SCHEMA_TABLE_NAMES,
} from "#db/migrations.ts";
import { createSession } from "#db/sessions.ts";
import { settings } from "#db/settings.ts";
import {
  type SqlStatement,
  sql,
  sqlList,
  sqlLiteral,
  sqlName,
} from "#db/sql.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { markCurrentSchemaMigrationPending } from "#test-utils/db/migration-test-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import { tempDir } from "#test-utils/files.ts";
import {
  resetTestSession,
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import {
  freshLockStamp,
  LONG_EXPIRED_LOCK_STAMP,
} from "#test-utils/migrations.ts";
import { expectNtfyNotification, stubNtfyFetch } from "#test-utils/mocks.ts";
import { invalidateTestDbCache } from "#test-utils/test-state.ts";

type BatchStatement = Parameters<ReturnType<typeof getDb>["batch"]>[0][number];

describeWithEnv("db > migration runtime", { db: true }, () => {
  const TEST_DB_URL = "libsql://abc-tickets-spencer.lite.bunnydb.net";

  /** Stale the schema hash marker and set a migration_lock at the given
   *  timestamp, batched into one write round-trip. */
  const setStaleSchemaAndLock = async (heldSince: Date): Promise<void> => {
    await getDb().batch(
      [
        sql`UPDATE settings SET value = 'stale' WHERE key = ${DB_SCHEMA_HASH_KEY}`,
        sql`INSERT INTO settings (key, value) VALUES (${MIGRATION_LOCK_KEY}, ${heldSince.toISOString()})`,
      ],
      "write",
    );
  };

  // Remove the migration_lock row and restore the db_schema_hash marker —
  // the shared cleanup step for every lock test's teardown.
  const restoreLockSettings = (): Promise<unknown> =>
    getDb().batch(
      [
        sql`DELETE FROM settings WHERE key = ${MIGRATION_LOCK_KEY}`,
        sql`UPDATE settings SET value = ${SCHEMA_HASH} WHERE key = ${DB_SCHEMA_HASH_KEY}`,
      ],
      "write",
    );

  const restoreLockTest = async () => {
    await restoreLockSettings();
  };

  const markMigrationsPending = async (
    migrationIds: string[],
  ): Promise<void> => {
    await executeBatch([
      sql`DELETE FROM ${sqlName(SCHEMA_MIGRATIONS_TABLE)} WHERE id IN (${sqlList(migrationIds)})`,
      sql`UPDATE settings SET value = 'stale' WHERE key IN (${sqlLiteral(LATEST_DB_UPDATE_KEY)}, ${sqlLiteral(DB_SCHEMA_HASH_KEY)})`,
    ]);
    invalidateInitDbCache();
  };

  /** Assert the stored schema hash marker holds the current schema hash once a
   *  migration run finishes. */
  const expectSchemaHashStored = async (): Promise<void> => {
    const result = await getDb().execute(
      sql`SELECT value FROM settings WHERE key = ${sqlLiteral(DB_SCHEMA_HASH_KEY)}`,
    );
    expect(result.rows[0]?.value).toBe(SCHEMA_HASH);
  };

  const statementSql = (statement: BatchStatement | InStatement): string =>
    Array.isArray(statement)
      ? statement[0]
      : typeof statement === "string"
        ? statement
        : statement.sql;

  const stubLockReleaseFailure = () => {
    const client = getDb();
    const execute = client.execute.bind(client);
    return stub(client, "execute", (statement: SqlStatement) =>
      statementSql(statement) ===
      "DELETE FROM settings WHERE key = ?1 AND value = ?2"
        ? Promise.reject(new Error("lock release failed"))
        : execute(statement),
    );
  };

  const expectMigrationFailureWith = async (second: string): Promise<void> => {
    const error = await initDb().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors.map(String)).toEqual([
      "Error: migration work failed",
      `Error: ${second}`,
    ]);
  };

  const expectRetiredAnswerTableAbsent = async (): Promise<void> => {
    const { rows } = await getDb().execute(
      sql`PRAGMA table_info(checkout_pending_answers)`,
    );
    expect(rows).toEqual([]);
  };

  describe("migration behaviour", () => {
    test("migrates an existing database without taking an inline backup", async () => {
      using tmpDir = tempDir();
      using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });
      await getDb().execute(
        sql`UPDATE settings SET value = 'stale' WHERE key = ${sqlLiteral(DB_SCHEMA_HASH_KEY)}`,
      );
      await markCurrentSchemaMigrationPending();
      await initDb();

      // The migration completed...
      await expectSchemaHashStored();

      // ...and no backup was written — backups are now taken out-of-band.
      const files = [...Deno.readDirSync(tmpDir.path)]
        .map((e) => e.name)
        .filter((n) => n.startsWith("backup-"));
      expect(files.length).toBe(0);
    });

    for (const tableExists of [true, false]) {
      test(`retires staged checkout answers ${tableExists ? "after" : "before"} the old checkpoint`, async () => {
        const pending = ["2026-11-28_drop_checkout_pending_answers"];
        if (tableExists) {
          await executeBatch([
            sql`CREATE TABLE checkout_pending_answers (
              session_index TEXT PRIMARY KEY, sealed TEXT NOT NULL,
              created_at TEXT NOT NULL, link_ends_at TEXT
            )`,
            sql`INSERT INTO checkout_pending_answers VALUES ('index', 'sealed', '2026-10-01', NULL)`,
          ]);
        } else {
          pending.push("2026-09-29_checkout_pending_answers");
        }
        await markMigrationsPending(pending);

        await initDb();

        await expectSchemaHashStored();
        await expectRetiredAnswerTableAbsent();
      });
    }

    test("keeps booking originals when the history key expands to lines and tickets", async () => {
      await executeBatch([
        sql`DROP TABLE answers_at_booking`,
        sql`CREATE TABLE answers_at_booking (attendee_id INTEGER NOT NULL,
          question_id INTEGER NOT NULL, question_text TEXT NOT NULL,
          answer_id INTEGER, answer_text TEXT, free_text TEXT, free_text_index TEXT)`,
        sql`CREATE UNIQUE INDEX idx_answers_at_booking_unique
          ON answers_at_booking (attendee_id, question_id)`,
        sql`INSERT INTO answers_at_booking VALUES (1, 2, 'original', NULL, NULL, NULL, NULL)`,
      ]);
      await markMigrationsPending(["2026-11-28_line_answers_at_booking"]);
      await initDb();
      await getDb().execute(sql`INSERT INTO answers_at_booking
        (attendee_id, question_id, question_text, booking_row_id)
        VALUES (1, 2, 'same question, another line', 3)`);
      const { rows } = await getDb().execute(
        sql`SELECT question_text, booking_row_id, unit_index FROM answers_at_booking
          ORDER BY booking_row_id`,
      );
      expect(rows).toMatchObject([
        { booking_row_id: null, question_text: "original", unit_index: 0 },
        { booking_row_id: 3, unit_index: 0 },
      ]);
      await expectSchemaHashStored();
    });

    test("baselining writes nothing when every migration is already recorded", async () => {
      const client = getDb();
      const batch = client.batch.bind(client);
      const written: string[] = [];
      using _batch = stub(
        client,
        "batch",
        (statements: BatchStatement[], mode?: TransactionMode) => {
          written.push(...statements.map(statementSql));
          return batch(statements, mode);
        },
      );

      await baselineCurrentSchemaIfNeeded();

      // Nothing is missing, so no marker is re-stamped.
      expect(written).toEqual([]);
    });

    test("sends ntfy notification with DB_URL when migration lock is held", async () => {
      const { fetchStub, restore } = stubNtfyFetch({ DB_URL: TEST_DB_URL });
      using _env = restore;
      using _fetch = fetchStub;
      try {
        await setStaleSchemaAndLock(new Date());
        invalidateInitDbCache();

        await expect(initDb()).rejects.toThrow("migration_lock held");

        expectNtfyNotification(fetchStub, `E_DB_MIGRATION_LOCK ${TEST_DB_URL}`);
      } finally {
        await restoreLockTest();
      }
    });
  });

  describe("migration lock TTL", () => {
    test("fails fast when a concurrent migration holds the lock", async () => {
      const { fetchStub, restore } = stubNtfyFetch();
      using _env = restore;
      using _fetch = fetchStub;
      try {
        await setStaleSchemaAndLock(new Date());
        invalidateInitDbCache();

        await expect(initDb()).rejects.toThrow(MigrationInProgressError);
        invalidateInitDbCache();
        await expect(initDb()).rejects.toThrow("migration_lock held");

        expectNtfyNotification(fetchStub);
      } finally {
        await restoreLockTest();
      }
    });

    test("reclaims an expired lock so a stalled migration can complete", async () => {
      try {
        using _env = withEnv({
          LOCAL_STORAGE_PATH: undefined,
          STORAGE_ZONE_KEY: undefined,
          STORAGE_ZONE_NAME: undefined,
        });
        await setStaleSchemaAndLock(new Date(LONG_EXPIRED_LOCK_STAMP));
        await markCurrentSchemaMigrationPending();

        await initDb();

        await expectSchemaHashStored();
      } finally {
        await getDb().execute(
          sql`DELETE FROM settings WHERE key = ${sqlLiteral(MIGRATION_LOCK_KEY)}`,
        );
      }
    });

    test("keeps blocking while a lock is still within its TTL", async () => {
      try {
        await setStaleSchemaAndLock(new Date(freshLockStamp()));
        invalidateInitDbCache();

        await expect(initDb()).rejects.toThrow("migration_lock held");
      } finally {
        await restoreLockSettings();
      }
    });

    test("does not record completion or delete a successor lock after losing ownership", async () => {
      const migrations = await loadMigrations();
      const migration = migrations.at(-1)!;
      const originalVerify = migration.verify;
      const successorLock = `${new Date().toISOString()}|successor`;
      await markMigrationsPending([migration.id]);
      migration.verify = async () => {
        await originalVerify();
        await getDb().execute(
          sql`UPDATE settings SET value = ${successorLock} WHERE key = ${MIGRATION_LOCK_KEY}`,
        );
      };

      try {
        await expect(initDb()).rejects.toThrow("lock ownership was lost");
        const lock = await getDb().execute(
          sql`SELECT value FROM settings WHERE key = ${sqlLiteral(MIGRATION_LOCK_KEY)}`,
        );
        expect(lock.rows[0]?.value).toBe(successorLock);
        const marker = await getDb().execute(
          sql`SELECT id FROM ${sqlName(SCHEMA_MIGRATIONS_TABLE)} WHERE id = ${migration.id}`,
        );
        expect(marker.rows).toHaveLength(0);
      } finally {
        migration.verify = originalVerify;
        await getDb().execute(
          sql`DELETE FROM settings WHERE key = ${sqlLiteral(MIGRATION_LOCK_KEY)}`,
        );
      }
    });

    test("surfaces a lock release failure after otherwise successful work", async () => {
      await getDb().execute(
        sql`UPDATE settings SET value = 'stale' WHERE key = ${sqlLiteral(DB_SCHEMA_HASH_KEY)}`,
      );
      invalidateInitDbCache();
      const executeStub = stubLockReleaseFailure();

      try {
        await expect(initDb()).rejects.toThrow("lock release failed");
      } finally {
        executeStub.restore();
        await restoreLockSettings();
      }
    });

    test("reports migration and lock release failures together", async () => {
      const migrations = await loadMigrations();
      const migration = migrations.at(-1)!;
      const originalUp = migration.up;
      await markMigrationsPending([migration.id]);
      migration.up = () => Promise.reject(new Error("migration work failed"));
      const executeStub = stubLockReleaseFailure();

      try {
        await expectMigrationFailureWith("lock release failed");
      } finally {
        executeStub.restore();
        migration.up = originalUp;
        await restoreLockSettings();
      }
    });

    test("reports migration and progress marker failures together", async () => {
      const migrations = await loadMigrations();
      const [completedMigration, failingMigration] = migrations.slice(-2);
      const originalUp = failingMigration!.up;
      await markMigrationsPending([
        completedMigration!.id,
        failingMigration!.id,
      ]);
      failingMigration!.up = () =>
        Promise.reject(new Error("migration work failed"));
      const client = getDb();
      const batch = client.batch.bind(client);
      const batchStub = stub(
        client,
        "batch",
        (statements: BatchStatement[], mode?: TransactionMode) =>
          statements.some((statement) =>
            statementSql(statement).includes("SET value = value"),
          )
            ? Promise.reject(new Error("progress marker failed"))
            : batch(statements, mode),
      );

      try {
        await expectMigrationFailureWith("progress marker failed");
      } finally {
        batchStub.restore();
        failingMigration!.up = originalUp;
        await restoreLockSettings();
      }
    });
  });

  describe("resetDatabase", () => {
    test("drops all tables", async () => {
      await createTestListing({
        maxAttendees: 50,
        name: "Test Listing",
        thankYouUrl: "https://example.com",
      });
      await createSession(
        "test-token",
        "test-csrf",
        Date.now() + 1000,
        null,
        1,
      );

      await resetDatabase();
      invalidateTestDbCache();

      const tablesResult = await getDb().execute(
        sql`SELECT name FROM sqlite_master WHERE type='table'`,
      );
      expectExcludesAll(
        tablesResult.rows.map((r) => String(r.name)),
        [
          "listings",
          "attendees",
          "sessions",
          "settings",
          "login_attempts",
          "processed_payments",
          "activity_log",
        ],
      );
    });

    test("can reinitialize database after reset", async () => {
      await resetDatabase();
      invalidateTestDbCache();
      // resetDatabase() now clears the session cache, so the pre-reset session
      // cookie is no longer valid. Clear the test session so getTestSession()
      // falls through to a fresh login after setup completes.
      resetTestSession();
      await initDb({ allowMissingSettings: true });
      await expectRetiredAnswerTableAbsent();

      await settings.setup.complete(
        TEST_ADMIN_USERNAME,
        TEST_ADMIN_PASSWORD,
        "USD",
      );
      const listing = await createTestListing({
        maxAttendees: 25,
        name: "New Listing",
        thankYouUrl: "https://example.com",
      });

      expect(listing.id).toBe(1);
      expect(listing.name).toBe("New Listing");
    });

    test("rebuildWipedSchema rebuilds a wiped database directly", async () => {
      // The restore path calls this straight after resetDatabase() — with no
      // initDb state check or schema snapshot in between — so it must produce
      // a complete, bootable schema purely from the declarative SCHEMA.
      await resetDatabase();
      invalidateTestDbCache();
      resetTestSession();

      await rebuildWipedSchema();

      // Every app-schema table, index, and trigger is present...
      await verifyCurrentAppSchema();
      await expectRetiredAnswerTableAbsent();
      // ...and the schema markers were written, so a normal boot treats the
      // database as fully migrated rather than throwing MissingSettingsTable.
      await initDb();

      await settings.setup.complete(
        TEST_ADMIN_USERNAME,
        TEST_ADMIN_PASSWORD,
        "USD",
      );
      const listing = await createTestListing({ name: "Fresh Schema Listing" });
      expect(listing.name).toBe("Fresh Schema Listing");
    });

    test("fullSchemaCreateStatements builds every table and index from the declaration alone", () => {
      const statements = fullSchemaCreateStatements();

      // One CREATE TABLE per schema table, in SCHEMA (FK-dependency) order.
      const createdTables = statements
        .map(({ sql }) => sql.match(/^CREATE TABLE IF NOT EXISTS (\w+) /)?.[1])
        .filter((name) => name !== undefined);
      expect(createdTables).toEqual(SCHEMA_TABLE_NAMES);

      // Declared indexes ride along (spot-check a known one), and every
      // statement is IF NOT EXISTS so a replay can never fail.
      expect(
        statements.some(({ sql }) =>
          sql.includes("CREATE INDEX IF NOT EXISTS idx_attendees_kind"),
        ),
      ).toBe(true);
      for (const { sql } of statements) {
        assertStringIncludes(sql, "IF NOT EXISTS");
      }
    });
  });
});

import { type Client, createClient, type ResultSet } from "@libsql/client";
import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { ACTIVITY_LOG_BACKFILL_COMPLETE } from "#db/activity-log-backfill.ts";
import { getDb, setDb } from "#db/client.ts";
import { getAllListings } from "#db/listings/records.ts";
import { loadMigrations } from "#db/migrations/context.ts";
import { MissingSettingsTableError } from "#db/migrations/errors.ts";
import { MIGRATION_IDS } from "#db/migrations/registry.ts";
import {
  initDb,
  invalidateInitDbCache,
  LATEST_UPDATE,
  resetDatabase,
  SCHEMA_HASH,
} from "#db/migrations.ts";
import { CONTENT_REVISION_KEY } from "#db/revision-sql.ts";
import { sql } from "#db/sql.ts";
import { sqlOf } from "#db/sql-text.ts";
import { parseEnabledFeatures } from "#shared/admin-features.ts";
import { insertBrokenImage } from "#test-utils/admin-images.ts";
import { markMigrationsForRerun } from "#test-utils/db/migration-test-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { listingRowStatement } from "#test-utils/db-helpers/listing-row.ts";
import {
  stubClient,
  stubResultSet,
} from "#test-utils/db-helpers/result-set.ts";
import { stubNtfyFetch } from "#test-utils/fetch-stub.ts";
import {
  appliedMigrationIds,
  assertSchemaEmpty,
  schemaMarkerKeys,
  settingsTableExists,
  settingsValueOrNull,
  simulateUpgradeFromRelease,
  tableExists,
} from "#test-utils/migrations.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { saveAModifier, settingValue } from "#test-utils/settings.ts";
import { invalidateTestDbCache } from "#test-utils/test-state.ts";

const MIGRATIONS = await loadMigrations();
describeWithEnv("db > migrations", { db: true }, () => {
  describe("initDb version check", () => {
    const mockMigrationClient = (
      route: (sql: string) => Promise<ResultSet> | undefined,
    ): Client => {
      const run = (statement: Parameters<Client["batch"]>[0][number]) => {
        const text = sqlOf(statement);
        return (
          route(text) ??
          Promise.reject(new Error(`unexpected migration query: ${text}`))
        );
      };
      return stubClient({
        batch: (statements) => Promise.all(statements.map(run)),
        execute: run,
      });
    };

    const rejectSettingsRead =
      (message: string): ((sql: string) => Promise<ResultSet> | undefined) =>
      (sql) =>
        sql.includes("FROM settings")
          ? Promise.reject(new Error(message))
          : undefined;

    const expectNtfySilent = async (
      client: Client,
      body: () => Promise<void>,
    ): Promise<void> => {
      const { fetchStub, restore } = stubNtfyFetch();
      using _env = restore;
      using _fetch = fetchStub;
      setDb(client);
      try {
        await body();
        expect(fetchStub.calls.map((call) => call.args[0])).not.toContain(
          "https://ntfy.sh/test-topic",
        );
      } finally {
        setDb(null);
      }
    };

    const createEmptySettingsTable = () =>
      getDb().execute(
        sql`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
      );

    /** The migration id is recorded in schema_migrations. */
    const assertMigrationApplied = async (id: string): Promise<void> => {
      assertArrayIncludes(await appliedMigrationIds(), [id]);
    };

    const bootstrapSettingsTable = async (
      preInit?: () => Promise<unknown>,
    ): Promise<void> => {
      await resetDatabase();
      invalidateTestDbCache();
      await preInit?.();
      await initDb({ allowMissingSettings: true });

      expect(await settingsTableExists()).toBe(true);
      expect(await schemaMarkerKeys()).toEqual([
        "db_schema_hash",
        "latest_db_update",
      ]);
      expect(await appliedMigrationIds()).toEqual([...MIGRATION_IDS].sort());
    };

    const runUpgrade = async (
      prevRelease: string,
      id: string,
    ): Promise<void> => {
      await simulateUpgradeFromRelease(prevRelease, id);
      await initDb();
      await assertMigrationApplied(id);
      expect(await settingsValueOrNull("latest_db_update")).toBe(LATEST_UPDATE);
    };

    it("initDb does not re-baseline over an orphaned history row", async () => {
      // A restored backup may carry a row for a renamed migration id;
      // counting it would send every cold boot down the baseline reconcile.
      await getDb().execute(
        sql`INSERT INTO schema_migrations (id, description, applied_at) VALUES (${"2020-01-01_renamed_away_long_ago"}, ${"orphan"}, ${"2020-01-01"})`,
      );
      invalidateInitDbCache();

      const seen: string[] = [];
      const restore = recordQueries(seen);
      try {
        await initDb();
      } finally {
        restore();
        await getDb().execute(
          sql`DELETE FROM schema_migrations WHERE id = ${"2020-01-01_renamed_away_long_ago"}`,
        );
      }

      // The one probe answers everything; the baseline reconcile's
      // CREATE TABLE + SELECT id pair must not run.
      expect(
        seen.filter((sql) => sql.includes("applied_migrations")).length,
      ).toBe(1);
      expect(
        seen.filter(
          (sql) =>
            sql.includes("CREATE TABLE") ||
            sql.includes("SELECT id FROM schema_migrations"),
        ),
      ).toEqual([]);
    });

    it("installs a public revision on a site from the previous release", async () => {
      const db = getDb();
      await db.execute(
        sql`DELETE FROM settings WHERE key = ${CONTENT_REVISION_KEY}`,
      );
      await runUpgrade(
        "Link stock items to multiple listings with quantities.",
        "2026-12-19_content_revision",
      );
      const before = await settingsValueOrNull(CONTENT_REVISION_KEY);
      await db.execute(
        sql`INSERT INTO maintenance_tasks (name, next_run_at) VALUES ('after-upgrade', 0)`,
      );
      const after = await settingsValueOrNull(CONTENT_REVISION_KEY);
      expect(before).not.toBeNull();
      expect(after).not.toBe(before);
    });

    it("runs a schema-hash-neutral data migration on a site upgrading from the previous release", async () => {
      // A data-only migration leaves SCHEMA_HASH unchanged. Without a
      // LATEST_UPDATE bump beside it, a site last migrated at the previous
      // release reads up_to_date and baselines the migration id WITHOUT
      // running its up(); the bump flips the state to needs_migration.
      await getDb().execute(
        sql`INSERT OR REPLACE INTO settings (key, value) VALUES ('attendee_column_order', ${"{{name}}, {{listing}}, {{email}}"})`,
      );
      await runUpgrade(
        "Migrate listings.day_prices into the listing_prices 'day_count' dimension and drop the column.",
        "2026-07-03_attendee_listings_tag",
      );
      expect(await settingsValueOrNull("attendee_column_order")).toBe(
        "{{name}}, {{listings}}, {{email}}",
      );
    });

    it("runs the broken-image cleanup on a site upgrading from the previous release", async () => {
      await insertBrokenImage();
      await runUpgrade(
        "Index processed_payments by attendee for roster, export, and refund lookups.",
        "2026-07-12_remove_broken_image_records",
      );
      const images = await getDb().execute(sql`SELECT id FROM images`);
      expect(images.rows.map((row) => row.id)).toEqual([]);
    });

    it("runs the holiday date padding on a site upgrading from the previous release", async () => {
      await getDb().execute(
        sql`INSERT INTO holidays (name, start_date, end_date) VALUES (${"Upgrade Party"}, ${"2027-6-1"}, ${"2027-6-2"})`,
      );
      await runUpgrade(
        "Store each listing's minimum purchasable quantity, so buyers can only book none or at least that many.",
        "2026-10-07_holiday_date_padding",
      );
      const party = await getDb().execute(
        sql`SELECT start_date, end_date FROM holidays WHERE name = 'Upgrade Party'`,
      );
      expect(party.rows[0]).toMatchObject({
        end_date: "2027-06-02",
        start_date: "2027-06-01",
      });
    });

    it("runs the completed activity backfill migration on an old completed site", async () => {
      await getDb().execute(
        sql`DELETE FROM maintenance_tasks WHERE name = 'activity_log_backfill'`,
      );
      await runUpgrade(
        "Add secure local scheduled maintenance and durable task claims.",
        "2026-07-21_activity_backfill_complete",
      );
      const task = await getDb().execute(
        sql`SELECT checkpoint FROM maintenance_tasks WHERE name = 'activity_log_backfill'`,
      );
      expect(task.rows).toEqual([
        { checkpoint: ACTIVITY_LOG_BACKFILL_COMPLETE },
      ]);
    });

    it("moves feature visibility on a site upgrading from the previous release", async () => {
      await getDb().execute(
        sql`INSERT OR REPLACE INTO settings (key, value) VALUES ('has_logistics', 'true')`,
      );
      await getDb().execute(
        sql`INSERT OR REPLACE INTO settings (key, value) VALUES ('show_public_site', 'true')`,
      );
      await saveAModifier();
      await runUpgrade(
        "Delete image records whose stored filename is an encrypted empty string.",
        "2026-07-15_enabled_features",
      );
      const stored = await settingValue("enabled_features");
      expect(JSON.parse(stored)).toEqual({
        ...parseEnabledFeatures(""),
        logistics: true,
        modifiers: true,
        site: true,
      });
      expect(await settingsValueOrNull("has_logistics")).toBeNull();
      expect(await settingsValueOrNull("show_public_site")).toBeNull();
    });

    it("initDb restores stale markers after a crash between recording migrations and writing markers", async () => {
      // Crash state: all named migrations recorded in schema_migrations,
      // but the isolate died before refreshing the settings markers.
      await getDb().execute(
        sql`UPDATE settings SET value = 'stale' WHERE key = 'db_schema_hash'`,
      );
      await getDb().execute(
        sql`UPDATE settings SET value = 'stale' WHERE key = 'latest_db_update'`,
      );
      invalidateInitDbCache();

      await initDb();

      expect(await settingsValueOrNull("db_schema_hash")).toBe(SCHEMA_HASH);
      expect(await settingsValueOrNull("latest_db_update")).toBe(LATEST_UPDATE);
      expect(await settingsValueOrNull("migration_lock")).toBeNull();
    });

    it("recovers when the system errors partway through the pending migrations", async () => {
      // Seed a row that must survive a crash mid-upgrade and the recovery boot.
      const seeded = await getDb().execute(
        await listingRowStatement("crash-survivor"),
      );
      const listingId = Number(seeded.lastInsertRowid);

      // Make every migration pending again, as if the DB were mid-upgrade.
      await markMigrationsForRerun();

      // Simulate a crash between migrations: a migration halfway through the
      // sequence throws, so the ones before it are recorded but it and the
      // ones after it never run.
      const crashIndex = Math.floor(MIGRATIONS.length / 2);
      const crashing = MIGRATIONS[crashIndex]!;
      const upStub = stub(crashing, "up", () => {
        throw new Error("simulated crash between migrations");
      });

      try {
        await expect(initDb()).rejects.toThrow(
          "simulated crash between migrations",
        );

        // Partial progress, markers still "not up to date", lock freed.
        const partial = await appliedMigrationIds();
        expect(partial.length).toBeGreaterThan(0);
        expect(partial.length).toBeLessThan(MIGRATION_IDS.length);
        assert(!partial.includes(crashing.id));
        expect(await settingsValueOrNull("db_schema_hash")).toBe("stale");
        expect(await settingsValueOrNull("migration_lock")).toBeNull();
      } finally {
        // Always un-stub: a leaked stub would break every later test's migrations.
        upStub.restore();
      }

      // The next boot resumes and finishes the upgrade.
      invalidateInitDbCache();
      await initDb();

      expect(await appliedMigrationIds()).toEqual([...MIGRATION_IDS].sort());
      expect(await settingsValueOrNull("db_schema_hash")).toBe(SCHEMA_HASH);
      expect(await settingsValueOrNull("latest_db_update")).toBe(LATEST_UPDATE);
      // The pre-crash row survived the crash and the recovery re-run intact.
      const survived = await getDb().execute(
        sql`SELECT 1 FROM listings WHERE id = ${listingId}`,
      );
      expect(survived.rows.length).toBe(1);
    });

    it("initDb fails without rewriting markers when the schema does not match and no migration is pending", async () => {
      await getDb().execute(sql`DROP INDEX idx_listings_slug_index`);
      await getDb().execute(
        sql`UPDATE settings SET value = 'stale' WHERE key = 'db_schema_hash'`,
      );
      invalidateInitDbCache();

      await expect(initDb()).rejects.toThrow(
        "must ship with a new entry in MIGRATIONS",
      );

      expect(await settingsValueOrNull("db_schema_hash")).toBe("stale");
      expect(await settingsValueOrNull("migration_lock")).toBeNull();
    });

    it("initDb can be called multiple times safely", async () => {
      await initDb();

      const listings = await getAllListings();
      expect(listings).toEqual([]);
    });

    it("initDb does not treat transient settings read failures as a new database", async () => {
      await expectNtfySilent(
        mockMigrationClient(
          rejectSettingsRead("temporary libsql read failure"),
        ),
        async () => {
          await expect(initDb()).rejects.toThrow(
            "temporary libsql read failure",
          );
        },
      );
    });

    it("initDb does not treat transient lock write failures as an acquired lock", async () => {
      await expectNtfySilent(
        mockMigrationClient((sql) => {
          if (sql.includes("FROM settings")) {
            return Promise.resolve(
              stubResultSet([
                { key: "latest_db_update", value: "stale" },
                { key: "db_schema_hash", value: "stale" },
              ]),
            );
          }
          if (sql.includes("INSERT INTO settings")) {
            return Promise.reject(new Error("temporary libsql write failure"));
          }
          return;
        }),
        async () => {
          await expect(initDb()).rejects.toThrow(
            "temporary libsql write failure",
          );
        },
      );
    });

    it("initDb does not mistake another missing table for a missing settings table", async () => {
      setDb(
        mockMigrationClient(rejectSettingsRead("no such table: user_settings")),
      );
      try {
        const error = await initDb().catch((e: unknown) => e);
        expect(error).not.toBeInstanceOf(MissingSettingsTableError);
        assertStringIncludes(String(error), "no such table: user_settings");
      } finally {
        setDb(null);
      }
    });

    it("initDb recognizes a schema-qualified missing settings table error", async () => {
      setDb(
        mockMigrationClient(rejectSettingsRead("no such table: main.settings")),
      );
      try {
        await expect(initDb()).rejects.toBeInstanceOf(
          MissingSettingsTableError,
        );
      } finally {
        setDb(null);
      }
    });

    it("initDb refuses to bootstrap a fresh database by default", async () => {
      await resetDatabase();
      invalidateTestDbCache();

      await expect(initDb()).rejects.toBeInstanceOf(MissingSettingsTableError);

      expect(await settingsTableExists()).toBe(false);
    });

    it("initDb refuses to bootstrap an empty settings table by default", async () => {
      await resetDatabase();
      invalidateTestDbCache();
      await createEmptySettingsTable();

      await expect(initDb()).rejects.toThrow("settings table is uninitialized");

      await assertSchemaEmpty();
    });

    it("initDb bootstraps a missing settings table when explicitly allowed", async () => {
      await bootstrapSettingsTable();
      expect(await settingsTableExists()).toBe(true);
    });

    it("initDb bootstraps an empty settings table when explicitly allowed", async () => {
      await bootstrapSettingsTable(() => createEmptySettingsTable());
      expect(await tableExists("listings")).toBe(true);
    });
  });

  describe("initDb ready cache", () => {
    it("resetDatabase clears the ready cache so initDb re-checks", async () => {
      await initDb();

      await resetDatabase();
      invalidateTestDbCache();

      await expect(initDb()).rejects.toBeInstanceOf(MissingSettingsTableError);
    });

    it("a different client is not treated as ready", async () => {
      await initDb();

      const client = createClient({ url: ":memory:" });
      setDb(client);
      try {
        await expect(initDb()).rejects.toBeInstanceOf(
          MissingSettingsTableError,
        );
      } finally {
        setDb(null);
      }
    });
  });
});

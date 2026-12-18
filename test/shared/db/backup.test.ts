import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import {
  type BackupManifest,
  backupBudget,
  createBackupZip,
  inspectBackupZip,
  PostResetError,
  restoreFromSql,
  restoreFromZip,
  splitStatements,
} from "#db/backup.ts";
import { exportTable, snapshotReader } from "#db/backup-snapshot.ts";
import { getDb, queryAll, withReadSnapshot } from "#db/client.ts";
import { SCHEMA } from "#db/migrations/schema/index.ts";
import { TRIGGERS } from "#db/migrations/schema/triggers.ts";
import {
  initDb,
  LATEST_UPDATE,
  SCHEMA_HASH,
  SCHEMA_TABLE_NAMES,
} from "#db/migrations.ts";
import { sql } from "#db/sql.ts";
import {
  runWithSubrequestBudget,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";
import { unzipSync, zipSync } from "#shared/zip.ts";
import { heldCables } from "#test/blackbox/stock/hold-calendar.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestListing,
  storedListingNames,
} from "#test-utils/db-helpers/listings.ts";
import { stubResultSet } from "#test-utils/db-helpers/result-set.ts";

/** backupBudget under a request-style allowance of `total` calls. */
const budgetWithAllowance = (total: number) =>
  runWithSubrequestBudget(() =>
    withSubrequestAllowance(
      { database: total, external: total, total },
      backupBudget,
    ),
  );

/** Export one table through its own snapshot, as a dump would. */
const exportInSnapshot = async (table: string): Promise<string> =>
  (
    await withReadSnapshot((snapshot) =>
      exportTable(table, snapshotReader(snapshot)),
    )
  ).sql;

describeWithEnv("backup", { db: true }, () => {
  describe("backupBudget", () => {
    it("prices a small database at the fixed dump and storage calls", async () => {
      // Outside a request scope the full 50-call allowance is reported, and
      // every fixture table fits its first page: 3 dump + 3 storage calls.
      expect(await backupBudget()).toEqual({
        available: 50,
        fits: true,
        needed: 6,
      });
    });

    it("fits exactly when the allowance equals the need", async () => {
      const { needed } = await backupBudget();
      // Counting the rows spends one call, so an allowance one above the
      // need leaves exactly `needed` available — still a fit.
      expect(await budgetWithAllowance(needed + 1)).toEqual({
        available: needed,
        fits: true,
        needed,
      });
    });

    it("refuses when one call short of the need", async () => {
      const { needed } = await backupBudget();
      expect(await budgetWithAllowance(needed)).toEqual({
        available: needed - 1,
        fits: false,
        needed,
      });
    });
  });

  describe("splitStatements", () => {
    it("splits on semicolon-newline boundaries", () => {
      const stmts = splitStatements(
        "INSERT INTO a VALUES (1);\nINSERT INTO b VALUES (2);",
      );
      expect(stmts).toHaveLength(2);
      expect(stmts[0]).toBe("INSERT INTO a VALUES (1);");
      expect(stmts[1]).toBe("INSERT INTO b VALUES (2);");
    });

    it("normalizes Windows newlines inside quoted values", () => {
      expect(
        splitStatements("INSERT INTO a VALUES ('first\r\nsecond');"),
      ).toEqual(["INSERT INTO a VALUES ('first\nsecond');"]);
    });

    it("returns empty array for empty input", () => {
      expect(splitStatements("")).toHaveLength(0);
      expect(splitStatements("   ")).toHaveLength(0);
    });

    it("handles trailing newline", () => {
      const stmts = splitStatements("INSERT INTO a VALUES (1);\n");
      expect(stmts).toHaveLength(1);
    });

    it("adds a terminator to a final statement that has none", () => {
      expect(splitStatements("mutated")).toEqual(["mutated;"]);
    });

    it("keeps a terminator on the final statement", () => {
      expect(splitStatements("SELECT 1;")).toEqual(["SELECT 1;"]);
    });

    it("ignores empty statements", () => {
      expect(splitStatements(";\nSELECT 1;")).toEqual(["SELECT 1;"]);
    });

    it("keeps semicolon-newlines inside quoted CSS values", () => {
      const cssInsert =
        "INSERT INTO settings (key, value) VALUES ('custom_css', '/* 🐸 Splish-Splash — a bright kids'' theme 🐳 */\n" +
        ":root {\n  --color-bg: #f2fcff;\n  --color-text: #0d3b45;\n}');";
      const nextInsert =
        "INSERT INTO settings (key, value) VALUES ('site_name', 'Frog pond');";

      expect(splitStatements(`${cssInsert}\n${nextInsert}`)).toEqual([
        cssInsert,
        nextInsert,
      ]);
    });
  });

  describe("createBackupZip", () => {
    it("creates zip with .sql files and manifest", async () => {
      await createTestListing({ name: "Zip Test" });
      const zipData = await createBackupZip();
      const files = unzipSync(zipData);

      // All tables present
      for (const table of SCHEMA_TABLE_NAMES) {
        assertArrayIncludes(Object.keys(files), [`${table}.sql`]);
      }

      // Manifest has correct schema hash
      const manifestJson = new TextDecoder().decode(files["manifest.json"]!);
      const manifest: BackupManifest = JSON.parse(manifestJson);
      expect(manifest.schemaHash).toBe(SCHEMA_HASH);
      expect(manifest.latestUpdate).toBe(LATEST_UPDATE);
      // A real instant, ISO-8601 formatted — not just any non-empty string.
      expect(new Date(manifest.timestamp).toISOString()).toBe(
        manifest.timestamp,
      );
      expect(manifest.tables.listings).toBe(1);
      assertStringIncludes(manifestJson, '\n  "latestUpdate"');
      // ZIP method 8 is DEFLATE; method 0 would store every entry uncompressed.
      expect(new DataView(zipData.buffer).getUint16(8, true)).toBe(8);
    });
  });

  describe("inspectBackupZip", () => {
    it("reads manifest from backup zip", async () => {
      const { manifest } = inspectBackupZip(await createBackupZip());
      expect(manifest).not.toBeNull();
      expect(manifest!.schemaHash).toBe(SCHEMA_HASH);
    });

    it("returns null for zip without manifest", () => {
      expect(
        inspectBackupZip(
          zipSync({
            "attendee_statuses.sql": new TextEncoder().encode(
              "INSERT INTO attendee_statuses (id) VALUES (1);",
            ),
            "schema_migrations.sql": new TextEncoder().encode(
              "INSERT INTO schema_migrations (id) VALUES ('initial');",
            ),
            "settings.sql": new TextEncoder().encode(
              "INSERT INTO settings (key, value) VALUES ('k', 'v');",
            ),
          }),
        ).manifest,
      ).toBeNull();
    });

    it("rejects a manifest with an invalid shape", () => {
      const encoder = new TextEncoder();
      const zip = zipSync({
        "manifest.json": encoder.encode(JSON.stringify({ wrong: "shape" })),
      });
      expect(() => inspectBackupZip(zip)).toThrow("Backup manifest is invalid");
    });

    it("rejects a manifest missing required fields", () => {
      const encoder = new TextEncoder();
      const zip = zipSync({
        "manifest.json": encoder.encode(
          JSON.stringify({ latestUpdate: "ok", schemaHash: "ok" }),
        ),
      });
      expect(() => inspectBackupZip(zip)).toThrow("Backup manifest is invalid");
    });

    it("rejects an archive with no restorable SQL", () => {
      expect(() => inspectBackupZip(zipSync({}))).toThrow(
        "Backup contains no restorable SQL statements",
      );
    });

    it("lists every populated table whose data is missing", () => {
      const cases = [
        [{ listings: 1 }, "listings"],
        [{ attendees: 2, listings: 1 }, "attendees, listings"],
      ] as const;

      for (const [tables, names] of cases) {
        const zip = zipSync({
          "manifest.json": new TextEncoder().encode(
            JSON.stringify({
              latestUpdate: LATEST_UPDATE,
              schemaHash: SCHEMA_HASH,
              tables,
              timestamp: "2026-07-22T00:00:00.000Z",
            }),
          ),
        });
        expect(() => inspectBackupZip(zip)).toThrow(
          `Backup is missing data for tables: ${names}`,
        );
      }
    });

    it("counts SQL statements across files in zip", async () => {
      await createTestListing({ name: "Count Test" });
      const inspection = inspectBackupZip(await createBackupZip());
      expect(inspection.statementCount).toBeGreaterThanOrEqual(2);
    });
  });

  describe("restoreFromSql", () => {
    const dumpWithFutureMigrations = async (ids: string[]): Promise<string> => {
      const recorded = await exportInSnapshot("schema_migrations");
      return `${recorded}\n${ids
        .map(
          (id) =>
            `INSERT INTO "schema_migrations" ("id", "description", "applied_at") VALUES ('${id}', 'Future change', '2099-01-01T00:00:00.000Z');`,
        )
        .join("\n")}`;
    };

    it("restores data from SQL statements", async () => {
      await createTestListing({ name: "Before Restore" });
      const dump = await exportInSnapshot("listings");
      await restoreFromSql(dump);
      expect(await storedListingNames()).toEqual(["Before Restore"]);
    });

    it("clears existing data before restoring", async () => {
      await createTestListing({ name: "Gone" });
      await restoreFromSql("");
      expect(await storedListingNames()).toEqual([]);
    });

    it("initDb re-checks markers after a restore instead of trusting the ready cache", async () => {
      await initDb(); // the client is confirmed ready and cached

      // Restore a backup whose markers predate the current schema.
      await restoreFromSql(
        "INSERT INTO settings (key, value) VALUES ('latest_db_update', 'from-old-backup');\n" +
          "INSERT INTO settings (key, value) VALUES ('db_schema_hash', 'from-old-backup');\n",
      );

      await initDb();

      const result = await getDb().execute(
        sql`SELECT value FROM settings WHERE key = 'db_schema_hash'`,
      );
      expect(result.rows[0]?.value).toBe(SCHEMA_HASH);
    });

    it("refuses one future migration before wiping existing data", async () => {
      await createTestListing({ name: "Still here" });

      await expect(
        restoreFromSql(
          await dumpWithFutureMigrations(["2099-01-01_from_the_future"]),
        ),
      ).rejects.toThrow("2099-01-01_from_the_future");
      expect(await storedListingNames()).toEqual(["Still here"]);
    });

    it("explains every future migration and how to proceed", async () => {
      const ids = [
        "2099-01-01_first_future_change",
        "2099-01-02_second_future_change",
      ];
      const error = await restoreFromSql(
        await dumpWithFutureMigrations(ids),
      ).catch((caught: unknown) => caught);

      expect((error as Error).message).toBe(
        "Backup is from a newer version of the app: it records migration(s) " +
          `newer than this build knows (${ids.join(", ")}). ` +
          "Update the site to that version or newer, then restore this backup.",
      );
    });

    it("marks failures after reset with their exact cause", async () => {
      const error = await restoreFromSql("", ({ stage }) => {
        if (stage === "rebuilding") throw new Error("rebuild stopped");
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PostResetError);
      expect((error as Error).name).toBe("PostResetError");
      expect((error as Error).message).toBe("Error: rebuild stopped");
    });
  });

  describe("restoreFromZip", () => {
    it("restores a sealed hold and its original retry key", async () => {
      using _clock = new FakeTime("2026-12-19T10:00:00Z");
      const { command, place, placed } = await heldCables();
      const zip = await createBackupZip();
      const dump = new TextDecoder().decode(unzipSync(zip)["stock_holds.sql"]);
      expect(dump).not.toContain(command.held_for);
      await restoreFromZip(zip);
      const replay = await place();
      expect(replay.status).toBe(200);
      expect(replay.body).toEqual({ ...placed, replayed: true });
    });
    it("round-trips backup and restore", async () => {
      await createTestListing({ name: "Zip Restore Test" });
      const zip = await createBackupZip();
      const progress: Array<{ stage: string; statementCount: number }> = [];
      await restoreFromZip(zip, (event) => progress.push(event));
      expect(await storedListingNames()).toEqual(["Zip Restore Test"]);
      expect(progress.map(({ stage }) => stage)).toEqual([
        "checking",
        "resetting",
        "rebuilding",
        "importing",
        "clearing-caches",
      ]);
      expect(progress.map(({ statementCount }) => statementCount)).toEqual(
        Array(5).fill(inspectBackupZip(zip).statementCount),
      );
    });

    it("preserves CSS with emojis and semicolon-newlines through roundtrip", async () => {
      const css =
        "/* 🐸 Splish-Splash — a bright kids' theme 🐳 */\n\n" +
        ":root {\n  --color-bg: #f2fcff;\n  --color-text: #0d3b45;\n}";
      await getDb().execute(
        sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${"custom_css"}, ${css})`,
      );
      await restoreFromZip(await createBackupZip());
      const restored = await queryAll<{ value: string }>(
        sql`SELECT value FROM settings WHERE key = 'custom_css'`,
      );
      expect(restored).toEqual([{ value: css }]);
    });

    it("allows a manifest backup to omit empty table files", async () => {
      const encoder = new TextEncoder();
      const partial = zipSync({
        "manifest.json": encoder.encode(
          JSON.stringify({
            latestUpdate: LATEST_UPDATE,
            schemaHash: SCHEMA_HASH,
            tables: { settings: 1 },
            timestamp: "2026-07-22T00:00:00.000Z",
          }),
        ),
        "settings.sql": encoder.encode(
          "INSERT INTO settings (key, value) VALUES ('k', 'v');",
        ),
      });
      await restoreFromZip(partial);
      const rows = await queryAll<{ value: string }>(
        sql`SELECT value FROM settings WHERE key = 'k'`,
      );
      expect(rows[0]!.value).toBe("v");
    });

    it("lists unsupported table data before wiping the database", async () => {
      await createTestListing({ name: "Still here" });
      const cases = [
        [["events"], "events"],
        [["event_attendees", "events"], "event_attendees, events"],
      ] as const;

      for (const [tables, names] of cases) {
        const unsupported = zipSync(
          Object.fromEntries(
            tables.map((table) => [
              `${table}.sql`,
              new TextEncoder().encode(
                `INSERT INTO "${table}" ("id") VALUES (1);`,
              ),
            ]),
          ),
        );
        await expect(restoreFromZip(unsupported)).rejects.toThrow(
          `Backup contains data for tables this app cannot restore: ${names}`,
        );
      }
      expect(await storedListingNames()).toEqual(["Still here"]);
    });

    const sqlOf = (stmt: string | { sql: string }): string =>
      typeof stmt === "string" ? stmt : stmt.sql;

    it("succeeds even when a stale read says the wiped database is up to date", async () => {
      // After the restore wipes every table, a lagging read replica can still
      // serve the old settings rows. The restore must never consult that state:
      // when it did (via initDb's state check), the stale "up to date" answer
      // routed it into schema verification against the wiped primary, and the
      // whole restore died with "missing table settings" — leaving the
      // operator's database empty.
      await createTestListing({ name: "Stale Read Survivor" });
      const zip = await createBackupZip();

      const client = getDb();
      const originalExecute = client.execute.bind(client);
      // The exact read initDb's state check issues; nothing else matches it.
      const isMarkerRead = (sql: string): boolean =>
        sql.includes("IN ('latest_db_update', 'db_schema_hash')");
      const staleMarkers = stubResultSet([
        { key: "latest_db_update", value: LATEST_UPDATE },
        { key: "db_schema_hash", value: SCHEMA_HASH },
      ]);
      {
        using _executeStub = stub(client, "execute", ((
          stmt: string | { sql: string },
        ) =>
          isMarkerRead(sqlOf(stmt))
            ? Promise.resolve(staleMarkers)
            : originalExecute(stmt as never)) as never);

        await restoreFromZip(zip);
      }

      expect(await storedListingNames()).toEqual(["Stale Read Survivor"]);
    });

    it("succeeds even when a schema snapshot still shows the pre-wipe tables", async () => {
      // resetDatabase()'s drops can also outrun the live-schema snapshot the
      // rebuild takes — even on the primary (read-your-writes propagation lag,
      // the effect VERIFY_RETRY_BACKOFF_MS documents). A stale snapshot that
      // claims every table still exists made the rebuild skip its CREATEs, so
      // the restore died on the truly-wiped primary with "no such table". The
      // rebuild must not consult the database at all.
      await createTestListing({ name: "Snapshot Lag Survivor" });
      const zip = await createBackupZip();

      const client = getDb();
      const originalBatch = client.batch.bind(client);
      // The full pre-wipe schema, exactly as a lagging snapshot would report
      // it: every table with all its columns, every index, every trigger.
      const preWipeSnapshot = [
        stubResultSet(
          SCHEMA.flatMap(([tbl, table]) =>
            table.columns.map(([col]) => ({ col, tbl })),
          ),
        ),
        stubResultSet(
          SCHEMA.flatMap(([, table]) =>
            (table.indexes ?? []).map((index) => ({ name: index.name })),
          ),
        ),
        stubResultSet(TRIGGERS.map((trigger) => ({ name: trigger.name }))),
      ];
      const isSnapshotRead = (
        stmts: Array<string | { sql: string }>,
      ): boolean =>
        stmts.some((stmt) => sqlOf(stmt).includes("pragma_table_info"));
      {
        using _batchStub = stub(client, "batch", ((
          stmts: Array<string | { sql: string }>,
          mode: unknown,
        ) =>
          isSnapshotRead(stmts)
            ? Promise.resolve(preWipeSnapshot)
            : originalBatch(stmts as never, mode as never)) as never);

        await restoreFromZip(zip);
      }

      expect(await storedListingNames()).toEqual(["Snapshot Lag Survivor"]);
    });
  });
});

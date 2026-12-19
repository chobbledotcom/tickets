import type { TransactionMode } from "@libsql/client";
import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  createBackupZip,
  inspectBackupZip,
  PostResetError,
  restoreFromSql,
  restoreFromZip,
} from "#db/backup.ts";
import { getDb, queryAll, queryOne } from "#db/client.ts";
import { verifyCurrentAppSchema } from "#db/migrations/schema-sync.ts";
import { CONTENT_REVISION_KEY } from "#db/revision-sql.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { unzipSync, zipSync } from "#shared/zip.ts";
import { loggedInWithFeatures } from "#test/blackbox/seed.ts";
import {
  costEditAction,
  createServiceEvent,
  LEDGER_PATH,
  recordCost,
  SERVICING_PATH,
} from "#test/blackbox/servicing/cost-forms.ts";
import { followed } from "#test/blackbox/settings.ts";
import { stockHoldBackupCases } from "#test/blackbox/stock/hold-backup.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("backup import batches", { db: true }, () => {
  const restoreAndInspectImport = async (
    dump: string,
  ): Promise<{
    midRestoreRevisions: (string | null)[];
    schemaObjects: string[] | null;
    sizes: number[];
  }> => {
    const client = getDb();
    const originalBatch = client.batch.bind(client);
    const sizes: number[] = [];
    const midRestoreRevisions: (string | null)[] = [];
    let schemaObjects: string[] | null = null;
    let importing = false;
    const runBatchAndRecordRevision = async (
      statements: SqlStatement[],
      mode?: TransactionMode,
    ) => {
      sizes.push(statements.length);
      const done = await originalBatch(statements, mode);
      const rev = await client.execute(
        sql`SELECT value FROM settings WHERE key = ${CONTENT_REVISION_KEY}`,
      );
      // single-assignment-ignore: record revision after each restore batch
      midRestoreRevisions.push(
        rev.rows[0]?.value ? String(rev.rows[0].value) : null,
      );
      return done;
    };
    {
      using _batchStub = stub(client, "batch", (async (
        statements: SqlStatement[],
        mode?: TransactionMode,
      ) => {
        const sqls = statements.map((statement) => statement.sql);
        if (sqls.includes("DELETE FROM settings")) {
          importing = true;
          const result = await client.execute(
            sql`SELECT name FROM sqlite_master WHERE name LIKE 'idx_%' OR name LIKE 'trg_%'`,
          );
          schemaObjects = result.rows.map(({ name }) => String(name));
          return runBatchAndRecordRevision(statements, mode);
        }
        if (importing && !sqls[0]!.includes(" INDEX IF NOT EXISTS ")) {
          return runBatchAndRecordRevision(statements, mode);
        }
        return originalBatch(statements, mode);
      }) as never);

      await restoreFromSql(dump);
    }
    return { midRestoreRevisions, schemaObjects, sizes };
  };

  const settingsDump = (values: string[]): string =>
    values
      .map(
        (value, index) =>
          `INSERT INTO settings (key, value) VALUES ('large_${index}', '${value}');`,
      )
      .join("\n");

  it("limits the number of statements in one transaction and withholds content_revision until rebuild ends", async () => {
    const dump = [
      `INSERT INTO settings (key, value) VALUES ('${CONTENT_REVISION_KEY}', 'stale-backup-rev');`,
      settingsDump(Array.from({ length: 50 }, (_, index) => String(index))),
    ].join("\n");
    const { midRestoreRevisions, sizes } = await restoreAndInspectImport(dump);

    expect(sizes).toEqual([50, 7]);
    expect(midRestoreRevisions).toEqual([null, null]);
    const finalRev = await queryOne<{ value: string }>(
      sql`SELECT value FROM settings WHERE key = ${CONTENT_REVISION_KEY}`,
    );
    expect(finalRev?.value).toMatch(/\S/);
    expect(finalRev?.value).not.toBe("stale-backup-rev");
    expect(
      await queryAll<{ count: number }>(
        sql`SELECT COUNT(*) AS count FROM settings WHERE key LIKE 'large_%'`,
      ),
    ).toEqual([{ count: 50 }]);
  });

  it("limits the SQL bytes in one transaction", async () => {
    const { sizes } = await restoreAndInspectImport(
      settingsDump(["a".repeat(300_000), "b".repeat(300_000)]),
    );

    expect(sizes).toEqual([5, 3]);
  });

  it("keeps data checks while deferring derived database work", async () => {
    const { schemaObjects } = await restoreAndInspectImport(
      settingsDump(["v"]),
    );

    assertArrayIncludes(schemaObjects ?? [], ["idx_listings_slug_index"]);
    assertArrayIncludes(schemaObjects ?? [], [
      "trg_attendee_answers_validate_insert",
    ]);
    assert(!(schemaObjects ?? []).includes("idx_maintenance_tasks_due"));
    assert(
      !(schemaObjects ?? []).includes(
        "trg_listing_attendees_aggregates_insert",
      ),
    );
    await verifyCurrentAppSchema();
  });

  it("clears rows committed before a later import batch fails", async () => {
    const committedPrefix = settingsDump(
      Array.from({ length: 47 }, (_, index) => String(index)),
    );
    const invalidStatement =
      "INSERT INTO holidays (id, date, stray_col) VALUES (1, '2026-01-01', 'bad');";

    await expect(
      restoreFromSql(`${committedPrefix}\n${invalidStatement}`),
    ).rejects.toThrow(PostResetError);

    expect(
      await queryAll<{ count: number }>(
        sql`SELECT COUNT(*) AS count FROM settings WHERE key LIKE 'large_%'`,
      ),
    ).toEqual([{ count: 0 }]);
    await verifyCurrentAppSchema();
  });
});

describeWithEnv("restored record ids", { db: true }, () => {
  stockHoldBackupCases(createBackupZip, restoreFromZip);
  const withSequences = (zip: Uint8Array, sequences: unknown): Uint8Array => {
    const { manifest } = inspectBackupZip(zip);
    const json = JSON.stringify({ ...manifest, sequences });
    return zipSync({
      ...unzipSync(zip),
      "manifest.json": new TextEncoder().encode(json),
    });
  };

  const roofRepair = async () => {
    const app = await loggedInWithFeatures();
    const { id } = await createServiceEvent(app, {
      name: "Roof repair",
      startDate: "2099-07-21",
    });
    const recorded = await recordCost(app, id, { amount: "35", memo: "Tiles" });
    return { app, id, recorded };
  };

  it("restores a live service event without holds and keeps its cost history through a correction and reversal", async () => {
    const { app, id, recorded } = await roofRepair();
    const action = costEditAction(recorded, id);
    await followed(
      app,
      await app.submitPage(recorded, action, { amount: "45" }),
    );
    const zip = await createBackupZip();
    await restoreFromSql("");
    await restoreFromZip(zip);

    expect(
      await queryAll(sql`SELECT attendee.service_date, cost.listing_id
        FROM attendees AS attendee
        JOIN service_costs AS cost ON cost.servicing_attendee_id = attendee.id
        WHERE attendee.id = ${id}`),
    ).toEqual([{ listing_id: null, service_date: "2099-07-21" }]);
    const restored = await app.get(`${SERVICING_PATH}/${id}`);
    expectIncludesAll(restored.html, ['value="2099-07-21"', "Tiles", ">£45<"]);
    const edit = await app.submitPage(restored, action, { amount: "40" });
    const corrected = await followed(app, edit);
    expect(corrected.html).toContain(">£40<");
    const reverse = await app.submitPage(corrected, `${action}/reverse`);
    const reversed = await followed(app, reverse);
    expectIncludesAll(reversed.html, [">£0<", "Reversed"]);
    const statement = await app.get(`${LEDGER_PATH}/business_cost/${id}`);
    expect(statement.html).toContain("Total service event costs: £0");
    const history = await queryAll<{ delta: number }>(
      sql`SELECT CASE WHEN source_type = 'business_cost'
        THEN amount ELSE -amount END AS delta FROM transfers
        WHERE (source_type = 'business_cost' AND source_id = ${String(id)})
           OR (dest_type = 'business_cost' AND dest_id = ${String(id)})
        ORDER BY id`,
    );
    expect(history.map(({ delta }) => delta)).toEqual([
      3500, 1000, -500, -4000,
    ]);
  });

  const deletedRoofRepairBackup = async () => {
    const { app, id, recorded } = await roofRepair();
    const path = `${SERVICING_PATH}/${id}`;
    await app.submitPage(recorded, `${path}/delete`);
    expect((await app.get(path)).status).toBe(404);
    return { app, id, zip: await createBackupZip() };
  };

  for (const format of ["current", "legacy"]) {
    it(`keeps a deleted service event's costs separate after a ${format} zip restore`, async () => {
      const { app, id, zip } = await deletedRoofRepairBackup();
      await restoreFromSql("");
      await restoreFromZip(
        format === "legacy" ? withSequences(zip, undefined) : zip,
      );

      const name = "Boiler inspection";
      const next = await createServiceEvent(app, {
        name,
        startDate: "2099-08-01",
      });
      expect(next.id).toBeGreaterThan(id);
      const ledger = (await app.get(LEDGER_PATH)).html;
      const fallback = `Service event #${id}`;
      expectIncludesAll(ledger, [fallback, "−£35"]);
      expect(ledger).not.toContain(`href="${SERVICING_PATH}/${next.id}"`);
      const statements = `${LEDGER_PATH}/business_cost`;
      const old = (await app.get(`${statements}/${id}`)).html;
      expectIncludesAll(old, [fallback, "Total service event costs: £35"]);
      expect(old).not.toContain(name);
      const fresh = (await app.get(`${statements}/${next.id}`)).html;
      expectIncludesAll(fresh, [name, "Total service event costs: £0"]);
      expect(fresh).not.toContain("£35");
    });
  }

  it("reserves both sides of old transfers and never lowers a restored id", async () => {
    const transfers = `INSERT INTO transfers
      (source_type, source_id, dest_type, dest_id, amount, occurred_at, recorded_at, reference, event_group) VALUES
      ('attendee', '12', 'revenue', '9', 100, 1, 1, 'a', 'a'),
      ('attendee', '9', 'modifier', '24', 100, 2, 2, 'b', 'b'),
      ('cost', '18', 'external', 'world', 100, 3, 3, 'c', 'c');`;
    const reserved = sql`SELECT name, seq FROM sqlite_sequence
      WHERE name IN ('attendees', 'listings', 'modifiers') ORDER BY name`;
    const { "manifest.json": _manifest, ...files } = unzipSync(
      await createBackupZip(),
    );
    await restoreFromSql(transfers);
    expect(await queryAll(reserved)).toEqual([
      { name: "attendees", seq: 12 },
      { name: "listings", seq: 18 },
      { name: "modifiers", seq: 24 },
    ]);

    const encoder = new TextEncoder();
    await restoreFromZip(
      zipSync({
        ...files,
        "attendees.sql": encoder.encode(
          "INSERT INTO attendees (id, created) VALUES (23, '2026-01-01');",
        ),
        "transfers.sql": encoder.encode(`${transfers}
          INSERT INTO transfers
          (source_type, source_id, dest_type, dest_id, amount, occurred_at, recorded_at, reference, event_group)
          VALUES ('attendee', '9', 'revenue', '39', 100, 4, 4, 'd', 'd');`),
      }),
    );
    expect(await queryAll(reserved)).toEqual([
      { name: "attendees", seq: 23 },
      { name: "listings", seq: 39 },
      { name: "modifiers", seq: 24 },
    ]);
  });

  it("keeps deleted ids without ledger entries and one sequence per table", async () => {
    const holiday = sql`INSERT INTO holidays (name, start_date, end_date)
      VALUES ('Day off', '2099-07-21', '2099-07-21')`;
    const db = getDb();
    await db.batch(
      [holiday, holiday, sql`DELETE FROM holidays WHERE id = 2`],
      "write",
    );
    const zip = await createBackupZip();
    await restoreFromZip(zip);
    const sequence = sql`SELECT seq FROM sqlite_sequence WHERE name = 'holidays'`;
    expect(await queryAll(sequence)).toEqual([{ seq: 2 }]);
    expect((await db.execute(holiday)).lastInsertRowid).toBe(3n);

    await restoreFromSql("");
    await restoreFromZip(withSequences(zip, { holidays: 0 }));
    expect(await queryAll(sequence)).toEqual([{ seq: 1 }]);
  });

  it("rejects invalid sequence metadata before the wipe", async () => {
    const zip = await createBackupZip();
    await getDb().execute(sql`INSERT INTO listings (created, max_attendees)
      VALUES ('2026-01-01', 10)`);
    for (const bad of [
      { unknown: 1 },
      { settings: 1 },
      { attendees: -1 },
      { attendees: 1.5 },
      { attendees: Number.MAX_SAFE_INTEGER + 1 },
      { attendees: "1" },
      null,
    ]) {
      await expect(restoreFromZip(withSequences(zip, bad))).rejects.toThrow(
        "Backup manifest is invalid",
      );
    }
    expect(await queryAll(sql`SELECT max_attendees FROM listings`)).toEqual([
      { max_attendees: 10 },
    ]);
  });

  it("keeps ledger ids reserved when manifest sequences lag behind transfers or are empty", async () => {
    const { id, zip } = await deletedRoofRepairBackup();

    for (const stale of [{}, { attendees: 0 }]) {
      await restoreFromSql("");
      await restoreFromZip(withSequences(zip, stale));
      expect(
        await queryOne<{ seq: number }>(
          sql`SELECT seq FROM sqlite_sequence WHERE name = 'attendees'`,
        ),
      ).toEqual({ seq: id });
    }
  });

  it("reports a newer build when a newer backup adds an empty autoincrement table", async () => {
    const zip = await createBackupZip();
    const { manifest } = inspectBackupZip(zip);
    const files = unzipSync(zip);
    const encoder = new TextEncoder();
    const migrations = new TextDecoder().decode(files["schema_migrations.sql"]);
    const newerMigration =
      'INSERT INTO "schema_migrations" ("id", "description", "applied_at") VALUES (\'2099-01-01_future_items\', \'Future\', \'2099-01-01T00:00:00.000Z\');';
    const newerZip = zipSync({
      ...files,
      "future_items.sql": encoder.encode(""),
      "manifest.json": encoder.encode(
        JSON.stringify({
          ...manifest,
          sequences: { ...manifest?.sequences, future_items: 4 },
          tables: { ...manifest?.tables, future_items: 0 },
        }),
      ),
      "schema_migrations.sql": encoder.encode(
        `${migrations}\n${newerMigration}`,
      ),
    });

    await expect(restoreFromZip(newerZip)).rejects.toThrow(
      "Backup is from a newer version of the app",
    );
  });

  it("ignores sequences for dropped legacy tables recorded in manifest.tables", async () => {
    const zip = await createBackupZip();
    const { manifest } = inspectBackupZip(zip);
    const files = unzipSync(zip);
    const legacyZip = zipSync({
      ...files,
      "manifest.json": new TextEncoder().encode(
        JSON.stringify({
          ...manifest,
          sequences: { ...manifest?.sequences, retired_records: 7 },
          tables: { ...manifest?.tables, retired_records: 0 },
        }),
      ),
    });

    await restoreFromZip(legacyZip);
    expect(
      await queryOne(
        sql`SELECT seq FROM sqlite_sequence WHERE name = 'retired_records'`,
      ),
    ).toBeNull();
  });
});

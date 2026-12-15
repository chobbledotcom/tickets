import type { TransactionMode } from "@libsql/client";
import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { PostResetError, restoreFromSql } from "#db/backup.ts";
import { getDb, queryAll, queryOne } from "#db/client.ts";
import { verifyCurrentAppSchema } from "#db/migrations/schema-sync.ts";
import { CONTENT_REVISION_KEY } from "#db/revision-sql.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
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

    expect(sizes).toEqual([50, 6]);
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

    expect(sizes).toEqual([5, 2]);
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

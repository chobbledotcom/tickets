import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { releaseMigrationLock } from "#db/migrations/lock.ts";
import {
  getAppliedMigrationIds,
  migrationMarkerStatement,
  recordMigrationBatch,
  writeSchemaMarkers,
} from "#db/migrations/markers.ts";
import { MIGRATION_IDS } from "#db/migrations/registry.ts";
import { SCHEMA_HASH } from "#db/migrations/schema/index.ts";
import {
  DB_SCHEMA_HASH_KEY,
  LATEST_DB_UPDATE_KEY,
  LATEST_UPDATE,
  MIGRATION_LOCK_KEY,
  SCHEMA_MIGRATIONS_TABLE,
} from "#db/migrations/schema/version.ts";
import type { Migration } from "#db/migrations/types.ts";
import { sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  settingsValueOrNull,
  takeMigrationLock,
} from "#test-utils/migrations.ts";

describeWithEnv("db > migrations > markers", { db: true }, () => {
  const testMigration: Migration = {
    description: "marker test migration",
    id: "marker-test-migration",
    up: () => Promise.resolve(),
    verify: () => Promise.resolve(),
  };

  const staleSchemaMarkers = async (): Promise<void> => {
    await getDb().execute(
      sql`UPDATE settings SET value = 'stale' WHERE key IN (${sqlLiteral(LATEST_DB_UPDATE_KEY)}, ${sqlLiteral(DB_SCHEMA_HASH_KEY)})`,
    );
  };

  const forgetTestMigration = async (): Promise<void> => {
    await getDb().execute(
      sql`DELETE FROM ${sqlName(SCHEMA_MIGRATIONS_TABLE)} WHERE id = ${testMigration.id}`,
    );
  };

  it("the marker statement records the migration's own id and description", () => {
    const statement = migrationMarkerStatement(testMigration, "2026-07-27");

    expect(statement.args).toEqual([
      testMigration.id,
      testMigration.description,
      "2026-07-27",
    ]);
  });

  it("writing schema markers stamps this build's update and hash", async () => {
    await staleSchemaMarkers();

    await writeSchemaMarkers();

    expect(await settingsValueOrNull(LATEST_DB_UPDATE_KEY)).toBe(LATEST_UPDATE);
    expect(await settingsValueOrNull(DB_SCHEMA_HASH_KEY)).toBe(SCHEMA_HASH);
  });

  it("labels the newest update with its stored sentence", async () => {
    const id = requireValue(MIGRATION_IDS.at(-1), "Missing migration");
    const latest = await getDb().execute(
      sql`SELECT description FROM ${sqlName(SCHEMA_MIGRATIONS_TABLE)} WHERE id = ${id}`,
    );
    expect(latest.rows).toEqual([{ description: LATEST_UPDATE }]);
  });

  it("the applied ids are every migration a fully-migrated database ran", async () => {
    const applied = await getAppliedMigrationIds();

    expect(MIGRATION_IDS.filter((id) => !applied.has(id))).toEqual([]);
  });

  it("recording a finished batch stamps the schema and frees the lock", async () => {
    const lockToken = await takeMigrationLock();
    try {
      await staleSchemaMarkers();

      await recordMigrationBatch([testMigration], true, lockToken);

      expect((await getAppliedMigrationIds()).has(testMigration.id)).toBe(true);
      expect(await settingsValueOrNull(DB_SCHEMA_HASH_KEY)).toBe(SCHEMA_HASH);
      expect(await settingsValueOrNull(MIGRATION_LOCK_KEY)).toBeNull();
    } finally {
      await releaseMigrationLock(lockToken);
      await forgetTestMigration();
    }
  });

  it("recording an unfinished batch leaves the schema markers alone", async () => {
    const lockToken = await takeMigrationLock();
    try {
      await staleSchemaMarkers();

      await recordMigrationBatch([testMigration], false, lockToken);

      expect((await getAppliedMigrationIds()).has(testMigration.id)).toBe(true);
      // More migrations are still to come, so this build's schema is not
      // claimed yet.
      expect(await settingsValueOrNull(DB_SCHEMA_HASH_KEY)).toBe("stale");
    } finally {
      await releaseMigrationLock(lockToken);
      await forgetTestMigration();
      await writeSchemaMarkers();
    }
  });
});

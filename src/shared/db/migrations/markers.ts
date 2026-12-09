/**
 * The rows that record what was applied: one marker per migration, plus
 * the two settings rows naming the schema this build expects.
 */

import { executeBatch, getDb } from "#db/client.ts";
import { stringColumnSet } from "#db/query.ts";
import { settingsVersionIncrement } from "#db/settings/cache.ts";
import { type SqlStatement, sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { nowIso } from "#shared/now.ts";
import {
  executeWhileMigrationLockOwned,
  releaseMigrationLockStatement,
  whileMigrationLockOwned,
} from "./lock.ts";
import { SCHEMA_HASH } from "./schema/index.ts";
import {
  DB_SCHEMA_HASH_KEY,
  LATEST_DB_UPDATE_KEY,
  LATEST_UPDATE,
  SCHEMA_MIGRATIONS_TABLE,
} from "./schema/version.ts";
import { createTableSql, currentSchemaTable } from "./schema-sql.ts";
import type { Migration } from "./types.ts";

/** The key/value pairs naming the schema this build expects. */
const SCHEMA_MARKERS = [
  [LATEST_DB_UPDATE_KEY, LATEST_UPDATE],
  [DB_SCHEMA_HASH_KEY, SCHEMA_HASH],
] as const;

const buildSchemaMarkerStatements =
  (build: (key: string, value: string) => SqlStatement) => (): SqlStatement[] =>
    SCHEMA_MARKERS.map(([key, value]) => build(key, value));

export const schemaMarkerStatements = buildSchemaMarkerStatements(
  (key, value) =>
    sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${sqlLiteral(key)}, ${value})`,
);

/** The same schema markers, written only while this request holds the lock. */
const ownedSchemaMarkerStatements = (lockToken: string): SqlStatement[] =>
  buildSchemaMarkerStatements((key, value) =>
    whileMigrationLockOwned(
      sql`INSERT OR REPLACE INTO settings (key, value) SELECT ${key}, ${value}`,
      lockToken,
    ),
  )();

export const writeSchemaMarkers = async (): Promise<void> => {
  await executeBatch(schemaMarkerStatements());
};

/** Build the INSERT that records a migration as applied. */
export const migrationMarkerStatement = (
  migration: Migration,
  appliedAt: string,
): SqlStatement =>
  sql`INSERT OR REPLACE INTO ${sqlName(SCHEMA_MIGRATIONS_TABLE)} (id, description, applied_at) VALUES (${migration.id}, ${migration.description}, ${appliedAt})`;

const buildMigrationMarkerStatements =
  (build: (migration: Migration, appliedAt: string) => SqlStatement) =>
  (migrations: Migration[]): SqlStatement[] => {
    const appliedAt = nowIso();
    return migrations.map((migration) => build(migration, appliedAt));
  };

const migrationMarkerStatements = buildMigrationMarkerStatements(
  migrationMarkerStatement,
);

const ownedMigrationMarkerStatements = (
  migrations: Migration[],
  lockToken: string,
): SqlStatement[] =>
  buildMigrationMarkerStatements((migration, appliedAt) =>
    whileMigrationLockOwned(
      sql`INSERT OR REPLACE INTO ${sqlName(SCHEMA_MIGRATIONS_TABLE)} (id, description, applied_at) SELECT ${migration.id}, ${migration.description}, ${appliedAt}`,
      lockToken,
    ),
  )(migrations);

/**
 * Record several completed migrations in one batch transaction, so one
 * round-trip replaces one write per migration. Callers only pass a non-empty
 * list.
 */
export const markMigrationsApplied = async (
  migrations: Migration[],
): Promise<void> => {
  await getDb().batch(migrationMarkerStatements(migrations), "write");
};

/** The rows one recording batch writes: a marker per applied migration, and
 * the shared version bump that publishes the rows those migrations wrote.
 * The migrations run outside the record spine — the images backfills, say —
 * so recording them moves the shared version too. Every isolate then re-reads
 * on its next request. */
const appliedStatements = (
  migrations: Migration[],
  lockToken: string,
): SqlStatement[] => [
  ...ownedMigrationMarkerStatements(migrations, lockToken),
  settingsVersionIncrement(),
];

/** Record migrations that finished before a later one failed, so the progress
 *  is not replayed on the next request. */
export const recordCompletedProgress = (
  migrations: Migration[],
  lockToken: string,
): Promise<void> =>
  executeWhileMigrationLockOwned(
    appliedStatements(migrations, lockToken),
    lockToken,
  );

/** Record one migration batch, optionally seal the finished schema, and release
 * its lock atomically. */
export const recordMigrationBatch = (
  migrations: Migration[],
  finished: boolean,
  lockToken: string,
): Promise<void> =>
  executeWhileMigrationLockOwned(
    [
      ...appliedStatements(migrations, lockToken),
      ...(finished ? ownedSchemaMarkerStatements(lockToken) : []),
      releaseMigrationLockStatement(lockToken),
    ],
    lockToken,
  );

const ensureMigrationTrackingTable = async (): Promise<void> => {
  await getDb().execute(
    createTableSql([
      SCHEMA_MIGRATIONS_TABLE,
      currentSchemaTable(SCHEMA_MIGRATIONS_TABLE),
    ]),
  );
};

export const getAppliedMigrationIds = async (): Promise<Set<string>> => {
  await ensureMigrationTrackingTable();
  const result = await getDb().execute(
    sql`SELECT id FROM ${sqlName(SCHEMA_MIGRATIONS_TABLE)}`,
  );
  return stringColumnSet(result.rows, "id");
};

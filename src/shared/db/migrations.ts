/**
 * Declarative schema with algorithmic application. To change the schema, add to
 * the table's `columns`, to SCHEMA after its FK dependencies, or to `indexes`.
 * Then update LATEST_UPDATE. The schema hash is computed automatically, so
 * migrations still re-run when you forget.
 *
 * This file is the boot path only. It works out what state the database is in
 * and routes to the right response.
 */

import { executeBatch, executeScript, getDb } from "#db/client.ts";
import { publicPageCache } from "#db/public-page-reads.ts";
import { INSTALL_CONTENT_REVISION } from "#db/revision-sql.ts";
import { readSettingEntries, settingsQuery } from "#db/settings/cache.ts";
import {
  type SqlStatement,
  sql,
  sqlList,
  sqlLiteral,
  sqlName,
} from "#db/sql.ts";
import type { StatementClient } from "#db/statement-client.ts";
import { lazyRef } from "#fp";
import { resetAllCaches } from "#shared/cache/registry.ts";
import { logDebug } from "#shared/logger/index.ts";
import { nowIso } from "#shared/now.ts";
import { addPendingWork, hasPendingWorkScope } from "#shared/pending-work.ts";
import { withErrorHandler } from "#shared/result.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  recordScriptVersion,
  SCRIPT_MARKER_KEYS,
} from "#shared/update/index.ts";
import {
  ensureDefaultAttendeeStatus,
  loadMigrations,
} from "./migrations/context.ts";
import {
  isMissingMigrationsTableError,
  isMissingSettingsTableError,
  MigrationInProgressError,
  MissingSettingsTableError,
} from "./migrations/errors.ts";
import {
  acquireMigrationLock,
  type MigrationLease,
  migrationLockHeldError,
  releaseAfterMigrationFailure,
  releaseMigrationLock,
  storedLease,
} from "./migrations/lock.ts";
import {
  migrationMarkerStatement,
  recordMigrationBatch,
  schemaMarkerStatements,
} from "./migrations/markers.ts";
import { MIGRATION_IDS } from "./migrations/registry.ts";
import {
  baselineCurrentSchemaIfNeeded,
  missingMigrations,
  restoreStaleSchemaMarkers,
  runPendingMigrations,
} from "./migrations/runner.ts";
import { SCHEMA, SCHEMA_HASH } from "./migrations/schema/index.ts";
import { TRIGGERS } from "./migrations/schema/triggers.ts";
import {
  DB_SCHEMA_HASH_KEY,
  LATEST_DB_UPDATE_KEY,
  LATEST_UPDATE,
  SCHEMA_MIGRATIONS_TABLE,
} from "./migrations/schema/version.ts";
import { fullSchemaCreateStatements } from "./migrations/schema-sql.ts";
import {
  applySchemaChanges,
  syncIndexes,
  syncTriggers,
} from "./migrations/schema-sync.ts";
import type { Migration } from "./migrations/types.ts";

export { SCHEMA_HASH, SCHEMA_TABLE_NAMES } from "./migrations/schema/index.ts";
export { LATEST_UPDATE } from "./migrations/schema/version.ts";
export type { Migration, SchemaRequirement } from "./migrations/types.ts";

// ─── Probing the database's state ───────────────────────────────

type DbState =
  | "up_to_date"
  | "needs_migration"
  | "missing_settings"
  | "uninitialized_settings";

/** Everything the boot path needs to know, answered by one round trip. */
type DbProbe = {
  state: DbState;
  /** Count of *current* migration ids recorded (orphaned rows from renamed
   *  migrations are ignored), or null when the table is missing. */
  appliedMigrations: number | null;
  values?: ReadonlyMap<string, string>;
};

const SCHEMA_MARKERS_SQL = settingsQuery(
  sql`${sqlLiteral(LATEST_DB_UPDATE_KEY)}, ${sqlLiteral(DB_SCHEMA_HASH_KEY)}`,
);

/** Read the schema state from the marker rows a probe returned. */
const markerState = (values: Map<string, string>): DbState => {
  if (!values.has(LATEST_DB_UPDATE_KEY) && !values.has(DB_SCHEMA_HASH_KEY)) {
    return "uninitialized_settings";
  }
  return values.get(LATEST_DB_UPDATE_KEY) === LATEST_UPDATE &&
    values.get(DB_SCHEMA_HASH_KEY) === SCHEMA_HASH
    ? "up_to_date"
    : "needs_migration";
};

const MISSING_SETTINGS_PROBE: DbProbe = {
  appliedMigrations: null,
  state: "missing_settings",
};

/** Run one probe query and translate its rows or failure into a DbProbe. */
const runProbeQuery = async (
  probe: SqlStatement,
  toProbe: (values: Map<string, string>) => DbProbe,
  onMissingHistory?: () => Promise<DbProbe>,
): Promise<DbProbe> => {
  try {
    return toProbe(new Map(await readSettingEntries(probe)));
  } catch (error) {
    if (isMissingSettingsTableError(error)) return MISSING_SETTINGS_PROBE;
    if (onMissingHistory && isMissingMigrationsTableError(error)) {
      return onMissingHistory();
    }
    throw error;
  }
};

/** Probe fallback when schema_migrations does not exist. The settings table
 *  can be missing too because SQLite reports one missing table at a time. */
const probeWithoutHistory = (): Promise<DbProbe> =>
  runProbeQuery(SCHEMA_MARKERS_SQL, (values) => ({
    appliedMigrations: null,
    state: markerState(values),
  }));

/** Read the schema state AND count the recorded migration history in one
 *  round trip — every isolate's first request pays for this. */
const probeDbState = (pageKeys?: readonly string[]): Promise<DbProbe> => {
  const keys = pageKeys
    ? [...SCRIPT_MARKER_KEYS, CONFIG_KEYS.SETTINGS_VERSION, ...pageKeys]
    : SCRIPT_MARKER_KEYS;
  return runProbeQuery(
    sql`${SCHEMA_MARKERS_SQL} UNION ALL ${settingsQuery(keys)} UNION ALL SELECT 'applied_migrations', CAST(COUNT(*) AS TEXT) FROM ${sqlName(SCHEMA_MIGRATIONS_TABLE)} WHERE id IN (${sqlList(MIGRATION_IDS)})`,
    (values) => ({
      appliedMigrations: Number(values.get("applied_migrations")),
      state: markerState(values),
      values,
    }),
    probeWithoutHistory,
  );
};

// ─── Creating a schema from scratch ─────────────────────────────

/** Seed and stamp a freshly created schema with the default attendee status,
 *  schema markers, and every migration marked applied. The next boot then
 *  treats the database as fully migrated. Shared by the fresh-install path
 *  and the restore rebuild. */
const sealFreshSchema = async (): Promise<void> => {
  await ensureDefaultAttendeeStatus();
  const migrations = await loadMigrations();
  const appliedAt = nowIso();
  await executeBatch([
    INSTALL_CONTENT_REVISION,
    ...schemaMarkerStatements(),
    ...migrations.map((migration) =>
      migrationMarkerStatement(migration, appliedAt),
    ),
  ]);
};

/**
 * Initialize a brand-new database directly from the current declarative schema.
 *
 * Empty databases do not need to replay every historical migration and verifier:
 * there is no legacy data to backfill or reshape. Creating the latest schema in
 * one pass keeps first boot fast while still recording every migration marker so
 * future boots use the normal up-to-date path.
 */
const initializeFreshSchema = async (): Promise<void> => {
  logDebug("Migration", "Initializing fresh database from current schema");
  await applySchemaChanges();
  await syncIndexes();
  await syncTriggers();
  await sealFreshSchema();
};

/**
 * Rebuild the full schema after resetDatabase(), WITHOUT reading the database
 * to decide what to create.
 *
 * Right after the drops, a replica and even a freshly-routed primary connection
 * can briefly serve the pre-wipe schema. A lagged answer can route boot into
 * verification against the wiped primary, or cause the rebuild to skip CREATEs
 * and leave the database empty.
 *
 * So every statement here is unconditional and idempotent, and nothing is
 * consulted first.
 */
export const rebuildWipedSchema = async (): Promise<void> => {
  logDebug("Migration", "Rebuilding wiped database from current schema");
  await executeBatch(fullSchemaCreateStatements());
  await executeScript(TRIGGERS.map((trigger) => trigger.sql));
  await sealFreshSchema();
};

// ─── Main migration ─────────────────────────────────────────────

/** A single migration that cannot finish within one request's subrequest
 *  budget stalls forever — every reload re-runs it and hits the same wall.
 *  Fail loudly instead, naming the migration to split. */
const migrationTooLargeError = (migration: Migration): Error =>
  new Error(
    `Migration ${migration.id} needs more database round-trips than a single ` +
      "request allows, so it cannot finish on the edge. Split it into smaller " +
      "migrations.",
  );

type InitDbOptions = {
  /** Set true only for setup, restore, and bootstrap callers that create a
   *  missing settings table. */
  allowMissingSettings?: boolean;
  /** Only public renders start with an empty, request-local snapshot. */
  pageKeys?: readonly string[];
};

/**
 * The client most recently confirmed ready by initDb. Because initDb runs on
 * every request, the hot path must cost zero queries once confirmed. Only
 * success is cached — failures are retried on the next call.
 */
const [getReadyClient, setReadyClient] = lazyRef<StatementClient | null>(
  () => null,
);

/** Forget the per-isolate "database is ready" cache. */
export const invalidateInitDbCache = (): void => {
  setReadyClient(null);
};

/**
 * Initialize database tables for an existing database.
 * Fresh database creation requires allowMissingSettings.
 * Uses an advisory lock to prevent concurrent migrations.
 * Only a cold public render with a current schema gets the probe rows.
 */
export const initDb = async (
  opts: InitDbOptions = {},
): Promise<ReadonlyMap<string, string> | undefined> => {
  const client = getDb();
  if (client === getReadyClient()) return;
  const stored = await initDbUncached(opts);
  // Self-record the running build's version so a parent host can read it back.
  // Best-effort and once per isolate (initDb caches the ready client below).
  // Inside a request, attach it as pending work so it overlaps instead of
  // gating the first response. Callers outside a request scope still wait for
  // it.
  const recorded = recordScriptVersion(stored);
  // A public render checks the revision right after rendering, so wait here
  // instead of bumping content_revision after the ETag is frozen.
  if (hasPendingWorkScope() && !publicPageCache()) {
    addPendingWork(recorded);
  } else {
    await recorded;
  }
  setReadyClient(client);
  return opts.pageKeys ? stored : undefined;
};

const requireAllowedInitialDbState = (
  state: DbState,
  allowMissingSettings: boolean,
): void => {
  if (allowMissingSettings) return;
  if (state === "missing_settings") throw new MissingSettingsTableError();
  if (state === "uninitialized_settings") {
    throw new MissingSettingsTableError(
      "Database settings table is uninitialized",
    );
  }
};

/** Finish the boot path when the markers match this build. The baseline
 *  reconcile runs only when the probe found incomplete history (a restored
 *  database), so a steady-state boot pays no extra round trips. */
const finishIfUpToDate = async (probe: DbProbe): Promise<boolean> => {
  if (probe.state !== "up_to_date") return false;
  if (probe.appliedMigrations !== MIGRATION_IDS.length) {
    await baselineCurrentSchemaIfNeeded();
  }
  return true;
};

type LockedMigrationResult = "continue" | "release" | "released";

const runAcquiredMigrations = async (
  recheck: DbProbe,
  lockToken: string,
): Promise<LockedMigrationResult> => {
  if (await finishIfUpToDate(recheck)) return "release";

  if (
    recheck.state === "missing_settings" ||
    recheck.state === "uninitialized_settings"
  ) {
    await initializeFreshSchema();
    return "release";
  }

  const pending = await missingMigrations();
  const [firstPending] = pending;
  if (firstPending === undefined) {
    await restoreStaleSchemaMarkers();
    return "release";
  }

  // The subrequest budget sets how many migrations run in one request.
  // runPendingMigrations applies what fits and saves headroom to record
  // progress and release the lock. A stale database then advances on every
  // reload instead of stalling on a full batch. Back-ups run out-of-band
  // because the edge budget cannot fit a full dump.
  const completed = await runPendingMigrations(pending, lockToken);
  if (completed.length === 0) throw migrationTooLargeError(firstPending);

  const finished = completed.length === pending.length;
  logDebug(
    "Migration",
    finished
      ? "Updating version marker..."
      : `Recorded ${completed.length} migrations; continuing on the next request...`,
  );
  await recordMigrationBatch(completed, finished, lockToken);
  return finished ? "released" : "continue";
};

/** Run `work` while holding `held`, releasing the lock if `work` fails. */
const withMigrationLease = <T>(
  held: MigrationLease,
  work: () => Promise<T>,
): Promise<T> =>
  withErrorHandler(work, async (error) => {
    if (held.stored) await releaseAfterMigrationFailure(held.token, error);
  });

const initDbUncached = async ({
  allowMissingSettings = false,
  pageKeys,
}: InitDbOptions): Promise<ReadonlyMap<string, string> | undefined> => {
  const probe = await probeDbState(pageKeys);
  if (await finishIfUpToDate(probe)) {
    // Never reuse rows from before a migration or a history repair.
    return probe.appliedMigrations === MIGRATION_IDS.length
      ? probe.values
      : undefined;
  }
  requireAllowedInitialDbState(probe.state, allowMissingSettings);

  const lease = await acquireMigrationLock(allowMissingSettings);
  if (lease === null) throw migrationLockHeldError();

  // Only a stored lease is ever given back. A database with no settings table
  // has no row to delete. Trying to delete it swaps this request's retry
  // message for the pointless write's failure. Re-check after acquiring the
  // lock because another process can finish before we take it. That check also
  // decides whether the lease is real yet.
  const { active, recheck } = await withMigrationLease(lease, async () => {
    const recheck = await probeDbState();
    const active = await storedLease(
      lease,
      recheck.state === "missing_settings",
    );
    return { active, recheck };
  });
  const result = await withMigrationLease(active, () =>
    runAcquiredMigrations(recheck, active.token),
  );
  if (result === "release" && active.stored) {
    await releaseMigrationLock(active.token);
  }
  if (result === "continue") {
    throw new MigrationInProgressError(
      "Database update is continuing on the next request.",
    );
  }
  return;
};

// ─── Reset ──────────────────────────────────────────────────────

/** Clear every module-level in-process cache.
 *
 *  Call after any operation that bypasses the normal write path (full reset,
 *  restore from backup) so stale reads cannot outlive the current isolate
 *  lifecycle. Both resetDatabase (in its finally block) and restoreFromSql
 *  (after executeBatch) use this for a consistent post-operation view.
 *
 *  Caches register with the cache registry when their modules load, so a
 *  lazily-loaded module that never ran has nothing to clear. This needs no
 *  static import of any cache module — only the initDb ready-client cache
 *  lives here. */
export const clearAllCaches = (): void => {
  invalidateInitDbCache();
  resetAllCaches();
};

/**
 * Reset the database by dropping all tables (reverse order for FK safety)
 */
export const resetDatabase = async (): Promise<void> => {
  try {
    await executeBatch(
      SCHEMA.toReversed().map(
        ([name]) => sql`DROP TABLE IF EXISTS ${sqlName(name)}`,
      ),
    );
  } finally {
    clearAllCaches();
  }
};

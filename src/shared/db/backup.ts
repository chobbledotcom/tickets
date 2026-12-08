/**
 * Database backup and restore — exports all tables as a single .zip archive
 * containing one .sql file per table plus a manifest.json with metadata.
 *
 * Key design decisions:
 * - Tables are exported/restored in SCHEMA order (FK-dependency safe)
 * - Restore uses bounded transactions so large imports do not time out
 * - SQL splitting preserves semicolons inside quoted multiline values
 * - Backups are stored unencrypted (sensitive data is already field-level encrypted)
 * - manifest.json enables preflight schema compatibility checks before restore
 */

import { unzipSync, zipSync } from "fflate";
import * as v from "valibot";
import {
  BACKUP_TABLE_NAMES,
  backupDumpDatabaseCalls,
  countSchemaTableRows,
  createBackup,
  type TableBackup,
} from "#db/backup-snapshot.ts";
import {
  backupKey,
  backupTimestamp,
  pruneOldBackups,
} from "#db/backup-storage.ts";
import { execute, executeBatch } from "#db/client.ts";
import {
  LEGACY_LISTING_ATTRIBUTE_LINKS,
  legacyListingLinkPairs,
  restoreLegacyListingLinks,
} from "#db/migrations/attribute-option-link-copy.ts";
import { MIGRATION_IDS } from "#db/migrations/registry.ts";
import {
  RESTORE_DEFERRED_INDEXES,
  RESTORE_DEFERRED_TRIGGERS,
} from "#db/migrations/schema/restore-work.ts";
import {
  clearAllCaches,
  LATEST_UPDATE,
  rebuildWipedSchema,
  resetDatabase,
  SCHEMA_HASH,
} from "#db/migrations.ts";
import {
  dumpMigrationState,
  legacyColumnRestores,
} from "#db/restore-legacy-columns.ts";
import { type SqlStatement, sql, sqlFromDump, sqlName } from "#db/sql.ts";
import { compact, reduce, sum } from "#fp";
import { utf8ByteLength } from "#shared/bytes.ts";
import { namedError } from "#shared/named-error.ts";
import { nowIso } from "#shared/now.ts";
import { uploadRaw } from "#shared/storage.ts";
import { getSubrequestRemaining } from "#shared/subrequest-budget.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

/** Thrown by restoreFromSql after resetDatabase() runs but a later step fails,
 *  so callers can distinguish a post-reset failure (DB wiped) from a pre-reset
 *  validation error (DB intact). */
export class PostResetError extends namedError("PostResetError") {}

// ─── Types ──────────────────────────────────────────────────────

/** Metadata stored in manifest.json inside the backup zip. */
const BackupManifestSchema = v.object({
  /** @unread-fields persisted-format: Backup manifest.json stores and validates this field. */
  latestUpdate: v.string(),
  schemaHash: v.string(),
  tables: v.record(v.string(), integerAtLeast(0)),
  timestamp: v.string(),
});

export type BackupManifest = v.InferOutput<typeof BackupManifestSchema>;

export interface BackupInspection {
  manifest: BackupManifest | null;
  statementCount: number;
}

const RESTORE_STAGES = [
  "checking",
  "resetting",
  "rebuilding",
  "importing",
  "clearing-caches",
] as const;

export type RestoreStage = (typeof RESTORE_STAGES)[number];

export interface RestoreProgress {
  stage: RestoreStage;
  statementCount: number;
}

export type RestoreProgressHandler = (progress: RestoreProgress) => void;

const ignoreRestoreProgress: RestoreProgressHandler = () => {};

// Each dump statement already contains up to 100 rows. Keep both the work and
// HTTP body of a remote libSQL transaction bounded while combining enough work
// to avoid one network round trip per statement.
const RESTORE_BATCH_STATEMENT_LIMIT = 50;
const RESTORE_BATCH_BYTE_LIMIT = 512 * 1024;
const RESTORE_CORE_TABLES = [
  "settings",
  "schema_migrations",
  "attendee_statuses",
] as const;

type RestoreBatchState = {
  completed: SqlStatement[][];
  current: { bytes: number; statements: SqlStatement[] };
};

const restoreBatches = ([first, ...statements]: [
  SqlStatement,
  ...SqlStatement[],
]): SqlStatement[][] => {
  const initial: RestoreBatchState = {
    completed: [],
    current: { bytes: utf8ByteLength(first.sql), statements: [first] },
  };
  const result = reduce((state: RestoreBatchState, statement: SqlStatement) => {
    const statementBytes = utf8ByteLength(statement.sql);
    if (
      state.current.statements.length === RESTORE_BATCH_STATEMENT_LIMIT ||
      state.current.bytes + statementBytes > RESTORE_BATCH_BYTE_LIMIT
    ) {
      state.completed.push(state.current.statements);
      state.current = { bytes: statementBytes, statements: [statement] };
    } else {
      state.current.statements.push(statement);
      state.current.bytes += statementBytes;
    }
    return state;
  }, initial)(statements);
  result.completed.push(result.current.statements);
  return result.completed;
};

/** Remove derived write-time work while rows are loaded. Unique indexes and
 * validation triggers stay active so corrupt backup rows fail immediately. */
const removeDeferredSchemaWork = async (): Promise<void> => {
  const drops = [
    ...RESTORE_DEFERRED_INDEXES.map(
      ({ name }) => sql`DROP INDEX IF EXISTS ${sqlName(name)}`,
    ),
    ...RESTORE_DEFERRED_TRIGGERS.map(
      ({ name }) => sql`DROP TRIGGER IF EXISTS ${sqlName(name)}`,
    ),
  ];
  await executeBatch(drops);
};

/** Rebuild deferred indexes one transaction at a time so indexing a populated
 * database cannot turn into one transaction that exceeds libSQL's deadline. */
const rebuildDeferredSchemaWork = async (): Promise<void> => {
  for (const { sql: statement } of RESTORE_DEFERRED_INDEXES) {
    await executeBatch([statement]);
  }
  for (const trigger of RESTORE_DEFERRED_TRIGGERS) {
    await execute(trigger.sql);
  }
};

interface OpenBackup {
  decoder: TextDecoder;
  files: Record<string, Uint8Array>;
}

const openBackup = (zipData: Uint8Array): OpenBackup => ({
  decoder: new TextDecoder(),
  files: unzipSync(zipData),
});

// ─── Helpers ────────────────────────────────────────────────────

/**
 * Split SQL text into individual statements.
 * Quoted values are consumed as whole tokens, so semicolons in multiline text
 * stay inside their INSERT. Both SQL quote forms escape themselves by doubling.
 */
export const splitStatements = (sql: string): string[] => {
  if (sql.trim() === "") return [];
  const normalized = sql.replace(/\r\n/g, "\n");
  const statements: string[] = [];
  let start = 0;
  const quoteOrStatementEnd = /'(?:''|[^'])*'|"(?:""|[^"])*"|;/gs;

  for (const token of normalized.matchAll(quoteOrStatementEnd)) {
    if (token[0] !== ";") continue;
    const statement = normalized.slice(start, token.index).trim();
    if (statement !== "") statements.push(`${statement};`);
    start = token.index + 1;
  }

  const remainder = normalized.slice(start).trim();
  if (remainder !== "") {
    statements.push(`${remainder};`);
  }
  return statements;
};

/** Build the manifest object for a backup */
const buildManifest = (
  tables: TableBackup[],
  timestamp: string,
): BackupManifest => ({
  latestUpdate: LATEST_UPDATE,
  schemaHash: SCHEMA_HASH,
  tables: Object.fromEntries(
    tables.map(({ table, rowCount }) => [table, rowCount]),
  ),
  timestamp,
});

/** Create a zip archive from table backups with manifest */
export const createBackupZip = async (): Promise<Uint8Array> => {
  const encoder = new TextEncoder();
  const timestamp = nowIso();
  const tables = await createBackup();
  const manifest = buildManifest(tables, timestamp);

  const files: Record<string, Uint8Array> = {
    "manifest.json": encoder.encode(JSON.stringify(manifest, null, 2)),
  };
  for (const { table, sql } of tables) {
    files[`${table}.sql`] = encoder.encode(sql);
  }
  return zipSync(files, { level: 1 });
};

/** Storage calls a backup makes after the dump: the upload, the prune's
 *  listing, and one pruned delete when the backup count rolls past the cap. */
const BACKUP_STORAGE_CALLS = 3;

export type BackupBudget = {
  available: number;
  fits: boolean;
  needed: number;
};

/**
 * Whether a full backup fits in the current request's remaining subrequest
 * allowance. Counting the rows costs one database call; `available` is what is
 * left after it. Only meaningful inside a request — the out-of-band
 * `deno task backup` runs with no allowance to fit in.
 *
 * The count is one snapshot attempt. A mid-dump transient blip replays the
 * whole attempt (`withReadSnapshot`), so a dump near the allowance can spend
 * the rest on the replay and fail the request; the admin retries, which starts
 * a fresh allowance.
 */
export const backupBudget = async (): Promise<BackupBudget> => {
  const needed =
    backupDumpDatabaseCalls(await countSchemaTableRows()) +
    BACKUP_STORAGE_CALLS;
  const available = getSubrequestRemaining().total;
  return { available, fits: needed <= available, needed };
};

/** Create a backup zip and upload it to storage. Returns the filename.
 *  Purges the oldest backups beyond MAX_BACKUPS after a successful upload. */
export const createAndUploadBackup = async (): Promise<string> => {
  const timestamp = backupTimestamp();
  const zipData = await createBackupZip();
  const filename = backupKey(timestamp);
  await uploadRaw(zipData, filename);
  await pruneOldBackups();
  return filename;
};

// ─── Restore ────────────────────────────────────────────────────

/** Read and validate manifest.json. Older backups without one remain restorable. */
const readManifestOrNull = (
  files: Record<string, Uint8Array>,
): BackupManifest | null => {
  const manifestBytes = files["manifest.json"];
  if (!manifestBytes) return null;
  const parsed: unknown = JSON.parse(new TextDecoder().decode(manifestBytes));
  const result = v.safeParse(BackupManifestSchema, parsed);
  if (!result.success) throw new Error("Backup manifest is invalid");
  return result.output;
};

interface InspectedSqlFile {
  statementCount: number;
  table: string;
}

const insertTableOrNull = (statement: string): string | null => {
  const match = /^INSERT\s+INTO\s+(?<table>"?[A-Za-z_]\w*"?)\s*\(/i.exec(
    statement,
  );
  return match?.groups?.table?.replaceAll('"', "") ?? null;
};

const insertTable = (statement: string, file: string): string => {
  const table = insertTableOrNull(statement);
  if (table === null) {
    throw new Error(
      `Backup file ${file} contains a statement that is not an INSERT`,
    );
  }
  return table;
};

const restoreStatement = (statement: string): SqlStatement =>
  insertTableOrNull(statement) === LEGACY_LISTING_ATTRIBUTE_LINKS
    ? restoreLegacyListingLinks(sqlFromDump(legacyListingLinkPairs(statement)))
    : sqlFromDump(statement);

const inspectSqlFiles = ({ decoder, files }: OpenBackup): InspectedSqlFile[] =>
  Object.entries(files)
    .filter(([name]) => name.endsWith(".sql"))
    .map(([name, content]) => {
      const statements = splitStatements(decoder.decode(content));
      if (
        statements.some(
          (statement) => utf8ByteLength(statement) > RESTORE_BATCH_BYTE_LIMIT,
        )
      ) {
        throw new Error(
          `Backup SQL statement is larger than ${RESTORE_BATCH_BYTE_LIMIT} bytes: ${name}`,
        );
      }
      const table = name.slice(0, -4);
      if (BACKUP_TABLE_NAMES.includes(table)) {
        const wrongTable = statements
          .map((statement) => insertTable(statement, name))
          .find((target) => target !== table);
        if (wrongTable !== undefined) {
          throw new Error(
            `Backup file ${name} contains SQL for ${wrongTable} instead of ${table}`,
          );
        }
      }
      return { statementCount: statements.length, table };
    });

const inspectOpenBackup = (backup: OpenBackup): BackupInspection => {
  const sqlFiles = inspectSqlFiles(backup);
  const unsupported = sqlFiles
    .filter(
      ({ statementCount, table }) =>
        statementCount > 0 && !BACKUP_TABLE_NAMES.includes(table),
    )
    .map(({ table }) => table);
  if (unsupported.length > 0) {
    throw new Error(
      `Backup contains data for tables this app cannot restore: ${unsupported.join(", ")}`,
    );
  }

  const statementCount = sum(sqlFiles.map((file) => file.statementCount));
  const manifest = readManifestOrNull(backup.files);
  const statementsByTable = new Map(
    sqlFiles.map(({ statementCount, table }) => [table, statementCount]),
  );
  const legacyRequiredTables = statementCount === 0 ? [] : RESTORE_CORE_TABLES;
  const requiredTables =
    manifest === null
      ? legacyRequiredTables
      : Object.entries(manifest.tables)
          .filter(([, rowCount]) => rowCount > 0)
          .map(([table]) => table);
  const missing = requiredTables.filter(
    (table) => !statementsByTable.get(table),
  );
  if (missing.length > 0) {
    const reason =
      manifest === null
        ? "Backup without a manifest is missing required data for tables"
        : "Backup is missing data for tables";
    throw new Error(`${reason}: ${missing.join(", ")}`);
  }
  if (statementCount === 0) {
    throw new Error("Backup contains no restorable SQL statements");
  }
  return {
    manifest,
    statementCount,
  };
};

/** Read the manifest and count SQL statements in one unzip pass. */
export const inspectBackupZip = (zipData: Uint8Array): BackupInspection =>
  inspectOpenBackup(openBackup(zipData));

/**
 * Restore the database from SQL content.
 * Drops all tables, reinitializes the schema, then executes all SQL
 * statements in bounded sequential transactions.
 *
 * Refuses a dump from a newer build BEFORE wiping anything: replaying it here
 * would silently discard newer-schema data (tables this build's schema lacks
 * are skipped), making an accidental rollback look like a successful restore.
 */
export const restoreFromSql = async (
  dump: string,
  onProgress: RestoreProgressHandler = ignoreRestoreProgress,
): Promise<void> => {
  const statements = splitStatements(dump);
  const report = (stage: RestoreStage): void =>
    onProgress({ stage, statementCount: statements.length });
  report("checking");
  const migrations = dumpMigrationState(statements, MIGRATION_IDS);
  if (migrations.fromNewerBuild.length > 0) {
    throw new Error(
      "Backup is from a newer version of the app: it records migration(s) " +
        `newer than this build knows (${migrations.fromNewerBuild.join(", ")}). ` +
        "Update the site to that version or newer, then restore this backup.",
    );
  }
  const replay = statements.map(restoreStatement);

  // Capture any failure and re-throw as PostResetError outside the catch to
  // avoid V8 coverage gaps on `throw` inside catch blocks for async functions.
  // resetDatabase() is inside the try so that partial-drop failures (e.g. the
  // sessions table already removed) are also routed as post-reset errors.
  let postResetErr: string | undefined;
  try {
    report("resetting");
    await resetDatabase();
    // The database was just wiped, so rebuild the schema with unconditional
    // IF NOT EXISTS creates. Never consult the database here — neither
    // initDb's state check nor a live-schema snapshot: right after the drops,
    // a replica and even the primary can briefly serve the pre-wipe schema
    // (read-your-writes lag), and a stale answer either routed boot into
    // schema verification against the wiped primary ("missing table
    // settings") or skipped the CREATEs and died at the import ("no such
    // table: settings").
    report("rebuilding");
    await rebuildWipedSchema();
    await removeDeferredSchemaWork();

    // Columns a pending migration has since dropped are re-added before replay
    // so the migration can consume them on the next boot. Derived indexes and
    // triggers stay absent during this load, avoiding per-row maintenance and
    // preserving aggregate values already stored in the backup. Data checks
    // remain active.
    report("importing");
    const restoreStatements: [SqlStatement, ...SqlStatement[]] = [
      sql`DELETE FROM ${sqlName(RESTORE_CORE_TABLES[0])}`,
      ...RESTORE_CORE_TABLES.slice(1).map(
        (table) => sql`DELETE FROM ${sqlName(table)}`,
      ),
      ...(migrations.hasPending ? legacyColumnRestores(statements) : []),
      ...replay,
    ];
    for (const batch of restoreBatches(restoreStatements)) {
      await executeBatch(batch);
    }
    await rebuildDeferredSchemaWork();
  } catch (err) {
    postResetErr = String(err);
  }
  if (postResetErr !== undefined) {
    // Batches committed before a later failure cannot be rolled back together.
    // Leave a complete empty schema instead of a partial copy of the backup.
    await resetDatabase();
    await rebuildWipedSchema();
    throw new PostResetError(postResetErr);
  }

  // The database restore is complete. Cache or progress failures must surface,
  // but must not enter the partial-restore cleanup and erase restored rows.
  clearAllCaches();
  report("clearing-caches");
};

/**
 * Restore the database from a zip archive.
 * Files are replayed in SCHEMA order (FK-dependency safe), not alphabetically.
 */
export const restoreFromZip = async (
  zipData: Uint8Array,
  onProgress: RestoreProgressHandler = ignoreRestoreProgress,
): Promise<void> => {
  const backup = openBackup(zipData);
  inspectOpenBackup(backup);
  const { decoder, files } = backup;
  // Iterate in SCHEMA order for FK safety.
  const allSql = compact(
    BACKUP_TABLE_NAMES.map((table) => files[`${table}.sql`]),
  ).map((content) => decoder.decode(content));

  // Every generated table file ends its statements with semicolons, so no
  // extra separator is needed between files.
  await restoreFromSql(allSql.join(""), onProgress);
};

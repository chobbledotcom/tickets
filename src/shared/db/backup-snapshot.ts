import type { Row } from "@libsql/client";
import { SEQUENCE_TABLES } from "#db/backup-sequences.ts";
import {
  queryBatch,
  resultRows,
  type TxScope,
  withReadSnapshot,
} from "#db/client.ts";
import { LEGACY_LISTING_ATTRIBUTE_LINKS } from "#db/migrations/attribute-option-link-copy.ts";
import { SCHEMA_TABLE_NAMES } from "#db/migrations.ts";
import { stringColumnSet } from "#db/query.ts";
import { type SqlStatement, sql, sqlList, sqlName } from "#db/sql.ts";
import { chunk, collectPages, mapSequential, sumOf } from "#fp";
import { readLimit } from "#shared/limits.ts";
import { requireValue } from "#shared/required-value.ts";

/** A single table's backup: table name, the SQL to repopulate it, and row count */
type TableBackup = {
  table: string;
  sql: string;
  rowCount: number;
};

export interface DatabaseBackup {
  sequences: Record<string, number>;
  tables: TableBackup[];
}

/** A deployment can back up a site before its link table migration. */
export const BACKUP_TABLE_NAMES = [
  ...SCHEMA_TABLE_NAMES,
  LEGACY_LISTING_ATTRIBUTE_LINKS,
];

/** Double-quote a SQL identifier (table or column name) */
const quoteId = (name: string): string => `"${name}"`;

const EXISTING_TABLES_SQL = sql`SELECT name FROM sqlite_master WHERE type = 'table'`;

/** Escape a SQL string value (single quotes doubled) */
const escapeSql = (value: unknown): string => {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  return `'${String(value).replace(/'/g, "''")}'`;
};

/** Max rows per multi-row INSERT. Batching writes the column list and
 *  statement prefix once per group instead of per row. This shrinks the dump
 *  and cuts the statements replayed on restore. */
const ROWS_PER_INSERT = 100;

/**
 * Rows fetched per keyset page when exporting a table. A whole-table
 * `SELECT *` makes libsqld serialize the whole result into one response. On
 * big tables that trips its "Response is too large" payload cap. Paging by
 * rowid keeps each read's response bounded. Overridable per call (tests) and
 * via the `BACKUP_PAGE_SIZE` env var.
 */
const DEFAULT_BACKUP_PAGE_SIZE = 500;

/** Result-set key carrying the keyset cursor (rowid). Stripped from the dump. */
const ROWID_ALIAS = "__backup_rowid__";

type BackupRow = Record<string, unknown>;

const tablePageStatement = (
  table: string,
  cursor: number,
  pageSize: number,
): SqlStatement =>
  sql`SELECT rowid AS ${sqlName(ROWID_ALIAS)}, * FROM ${sqlName(table)} WHERE rowid > ${cursor} ORDER BY rowid LIMIT ${pageSize}`;

const readBackupStart = async (snapshot: TxScope, pageSize: number) => {
  const existing = stringColumnSet(
    resultRows<Row>(await snapshot.execute(EXISTING_TABLES_SQL)),
    "name",
  );
  const tables = BACKUP_TABLE_NAMES.filter((table) => existing.has(table));
  const pages = tables.map((table) => tablePageStatement(table, 0, pageSize));

  // SQLite creates sqlite_sequence with the first AUTOINCREMENT table.
  if (!existing.has("sqlite_sequence")) {
    const firstPages = pages.length === 0 ? [] : await snapshot.batch(pages);
    return { firstPages, sequences: {}, tables };
  }

  const [sequenceResult, ...firstPages] = await snapshot.batch([
    sql`SELECT name, seq FROM sqlite_sequence WHERE name IN (${sqlList(SEQUENCE_TABLES)})`,
    ...pages,
  ]);
  const rows = resultRows<{ name: string; seq: number }>(sequenceResult);
  const sequences = Object.fromEntries(
    rows.map(({ name, seq }) => [name, seq]),
  );
  return { firstPages, sequences, tables };
};

/** The snapshot-scoped page reader a dump's keyset loop reads through. */
export type SnapshotReader = (statement: SqlStatement) => Promise<BackupRow[]>;

/** Run one page statement through the dump's snapshot. */
export const snapshotReader =
  (snapshot: TxScope): SnapshotReader =>
  async (statement) =>
    resultRows<BackupRow>(await snapshot.execute(statement));

type ColumnSpec = { colList: string; cols: string[] };

const columnSpec = (row: BackupRow): ColumnSpec => {
  const cols = Object.keys(row).filter((c) => c !== ROWID_ALIAS);
  return { colList: cols.map(quoteId).join(", "), cols };
};

type ExportCursor = {
  columns: ColumnSpec | null;
  cursor: number;
  suppliedPage: BackupRow[] | undefined;
};

type InsertChunk = { count: number; sql: string };

const pageInserts = (
  quoted: string,
  columns: ColumnSpec,
  rows: BackupRow[],
): InsertChunk[] => {
  const tuple = (row: BackupRow): string =>
    `(${columns.cols.map((c) => escapeSql(row[c])).join(", ")})`;
  return chunk(ROWS_PER_INSERT)(rows).map((group) => ({
    count: group.length,
    sql: `INSERT INTO ${quoted} (${columns.colList}) VALUES ${group
      .map(tuple)
      .join(", ")};`,
  }));
};

/** Export a single table as multi-row INSERT statements (deterministic order).
 *  Reads are keyset-paginated by rowid so no single response exceeds libsqld's
 *  payload cap. Every page comes from the caller's snapshot, so a dump mixes
 *  no database states. Column names come from the row keys (minus the cursor
 *  alias), so no extra schema query is needed. */
export const exportTable = async (
  table: string,
  read: SnapshotReader,
  pageSize: number = readLimit("BACKUP_PAGE_SIZE", DEFAULT_BACKUP_PAGE_SIZE),
  firstPage?: BackupRow[],
): Promise<{ sql: string; rowCount: number }> => {
  const quoted = quoteId(table);
  // App invariant: every table's rowids are positive autoincrement ids, so a
  // cursor starting below 1 reads the whole table.
  const inserts = await collectPages<ExportCursor, InsertChunk>(
    { columns: null, cursor: 0, suppliedPage: firstPage },
    async (state) => {
      const rows =
        state.suppliedPage ??
        (await read(tablePageStatement(table, state.cursor, pageSize)));
      const [firstRow] = rows;
      if (!firstRow) return { items: [], next: null };
      const columns = state.columns ?? columnSpec(firstRow);
      const items = pageInserts(quoted, columns, rows);
      if (rows.length < pageSize) return { items, next: null };
      const nextCursor = Number(
        requireValue(rows.at(-1), "Backup page row missing")[ROWID_ALIAS],
      );
      return {
        items,
        next: { columns, cursor: nextCursor, suppliedPage: undefined },
      };
    },
  );
  return {
    rowCount: sumOf((entry: InsertChunk) => entry.count)(inserts),
    sql: inserts.map((entry) => entry.sql).join("\n"),
  };
};

/** Row counts for every schema table, in SCHEMA order, in one round trip. */
export const countSchemaTableRows = async (): Promise<number[]> => {
  const results = await queryBatch(
    SCHEMA_TABLE_NAMES.map(
      (table) => sql`SELECT count(*) AS rowCount FROM ${sqlName(table)}`,
    ),
  );
  // count(*) always returns exactly one row per statement.
  return results.map(
    (result) =>
      requireValue(
        resultRows<{ rowCount: number }>(result)[0],
        "Schema table count row missing",
      ).rowCount,
  );
};

/** Database round trips a full dump makes for these row counts. Counts the
 *  snapshot begin, one batched table-list read, and one batched first page for
 *  every table. Tables spilling past one page add one extra read per extra
 *  page. Closing the snapshot costs no round trip. */
export const backupDumpDatabaseCalls = (
  rowCounts: number[],
  pageSize: number = readLimit("BACKUP_PAGE_SIZE", DEFAULT_BACKUP_PAGE_SIZE),
): number =>
  3 + sumOf((rows: number) => Math.floor(rows / pageSize))(rowCounts);

/** Create a full backup — one TableBackup per table in SCHEMA order. Every
 *  table is read from one database snapshot, so a write mid-dump cannot mix
 *  states. Skips tables that do not exist yet (for example, new tables about
 *  to be created by a migration). */
export const createBackup = async (): Promise<DatabaseBackup> =>
  withReadSnapshot(async (snapshot) => {
    const pageSize = readLimit("BACKUP_PAGE_SIZE", DEFAULT_BACKUP_PAGE_SIZE);
    const { firstPages, sequences, tables } = await readBackupStart(
      snapshot,
      pageSize,
    );
    const read = snapshotReader(snapshot);
    // The snapshot is one stream: its statements run one at a time.
    const backups = await mapSequential(
      async ([index, table]: readonly [
        number,
        string,
      ]): Promise<TableBackup> => ({
        table,
        ...(await exportTable(
          table,
          read,
          pageSize,
          resultRows<BackupRow>(
            requireValue(firstPages[index], "Backup first page result missing"),
          ),
        )),
      }),
    )([...tables.entries()]);
    return { sequences, tables: backups };
  });

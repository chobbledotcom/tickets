// effects: pure
/**
 * Backup `sqlite_sequence` metadata: pure schemas, constants, and SQL builders
 * that keep deleted autoincrement ids reserved across restores while tolerating
 * schema evolution across builds.
 */

import * as v from "valibot";
import type { RowAccountType } from "#accounting/accounts.ts";
import { SCHEMA } from "#db/migrations/schema/index.ts";
import { rowId } from "#db/migrations/schema/scalar-columns.ts";
import { type SqlStatement, sql, sqlRows } from "#db/sql.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

export const SEQUENCE_TABLES = SCHEMA.filter(([, table]) =>
  table.columns.some(([, type]) => type === rowId),
).map(([name]) => name);

const SEQUENCE_TABLE_SET: ReadonlySet<string> = new Set(SEQUENCE_TABLES);

const NON_SEQUENCE_TABLE_SET: ReadonlySet<string> = new Set(
  SCHEMA.map(([name]) => name).filter((name) => !SEQUENCE_TABLE_SET.has(name)),
);

/** Wire schema for `manifest.sequences`: table name to highest reserved id. */
export const BackupSequencesSchema = v.record(v.string(), integerAtLeast(0));

export type BackupSequences = v.InferOutput<typeof BackupSequencesSchema>;

/** True when every key in `manifest.sequences` is a sequence table of this
 * build, or an unknown table declared in `manifest.tables`. Known tables
 * without autoincrement are always rejected. */
export const hasValidManifestSequences = (manifest: {
  readonly sequences?: BackupSequences | undefined;
  readonly tables: Readonly<Record<string, number>>;
}): boolean =>
  manifest.sequences === undefined ||
  Object.keys(manifest.sequences).every(
    (table) =>
      !NON_SEQUENCE_TABLE_SET.has(table) &&
      (SEQUENCE_TABLE_SET.has(table) || Object.hasOwn(manifest.tables, table)),
  );

/** Keep only sequences that belong to autoincrement tables of this build. */
const knownSequences = (
  sequences: BackupSequences | undefined,
): BackupSequences =>
  sequences === undefined
    ? {}
    : Object.fromEntries(
        Object.entries(sequences).filter(([table]) =>
          SEQUENCE_TABLE_SET.has(table),
        ),
      );

const ACCOUNT_TABLES: Record<RowAccountType, string> = {
  attendee: "attendees",
  business_cost: "attendees",
  cost: "listings",
  modifier: "modifiers",
  revenue: "listings",
};

/** SQLite has no unique constraint on the table name. Combine `manifest.sequences`
 * with every id referenced by `transfers`, then replace the same row by rowid
 * only if the backup reserves more ids than the restored rows. */
export const restoreSequences = (
  sequences: BackupSequences | undefined,
): SqlStatement => {
  const known = knownSequences(sequences);
  return sql`WITH account_tables (kind, name) AS (VALUES ${sqlRows(Object.entries(ACCOUNT_TABLES))}),
    accounts (kind, id) AS (
      SELECT source_type, source_id FROM transfers
      UNION ALL
      SELECT dest_type, dest_id FROM transfers
    ),
    candidates (name, seq) AS (
      SELECT key, value FROM json_each(${JSON.stringify(known)})
      UNION ALL
      SELECT account_table.name, CAST(account.id AS INTEGER)
      FROM accounts AS account
      JOIN account_tables AS account_table USING (kind)
    ),
    reserved (name, seq) AS (
      SELECT name, MAX(seq) FROM candidates GROUP BY name
    )
    INSERT OR REPLACE INTO sqlite_sequence (rowid, name, seq)
    SELECT current.rowid, reserved.name, reserved.seq
    FROM reserved
    LEFT JOIN sqlite_sequence AS current ON current.name = reserved.name
    WHERE current.rowid IS NULL OR current.seq < reserved.seq`;
};

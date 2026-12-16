// effects: pure
import type { RowAccountType } from "#accounting/accounts.ts";
import { SCHEMA } from "#db/migrations/schema/index.ts";
import { rowId } from "#db/migrations/schema/scalar-columns.ts";
import { type SqlStatement, sql, sqlRows } from "#db/sql.ts";

export const SEQUENCE_TABLES = SCHEMA.filter(([, table]) =>
  table.columns.some(([, type]) => type === rowId),
).map(([name]) => name);

const ACCOUNT_TABLES: Record<RowAccountType, string> = {
  attendee: "attendees",
  business_cost: "attendees",
  cost: "listings",
  modifier: "modifiers",
  revenue: "listings",
};

/** Older backups keep both sides of a transfer after a record is gone. */
const LEDGER_SEQUENCES = sql`
  WITH account_tables (kind, name) AS (VALUES ${sqlRows(Object.entries(ACCOUNT_TABLES))}),
  accounts (kind, id) AS (
    SELECT source_type, source_id FROM transfers
    UNION ALL
    SELECT dest_type, dest_id FROM transfers
  )
  SELECT account_table.name, MAX(CAST(account.id AS INTEGER)) AS seq
  FROM accounts AS account JOIN account_tables AS account_table USING (kind)
  GROUP BY account_table.name`;

/** SQLite has no unique constraint on the table name. Replace the same row
 * by rowid only if the backup reserves more ids than the restored rows. */
export const restoreSequences = (
  sequences: Record<string, number> | undefined,
): SqlStatement => {
  const reserved =
    sequences === undefined
      ? LEDGER_SEQUENCES
      : sql`SELECT key AS name, value AS seq FROM json_each(${JSON.stringify(sequences)})`;
  return sql`INSERT OR REPLACE INTO sqlite_sequence (rowid, name, seq)
    SELECT current.rowid, reserved.name, reserved.seq
    FROM (${reserved}) AS reserved
    LEFT JOIN sqlite_sequence AS current ON current.name = reserved.name
    WHERE current.rowid IS NULL OR current.seq < reserved.seq`;
};

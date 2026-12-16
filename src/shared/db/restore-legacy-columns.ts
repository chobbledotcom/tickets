// effects: pure
/**
 * Reconcile an older backup's dump with the current schema before it replays.
 * Pure. A restore rebuilds at the current schema, and the backup's
 * schema_migrations rows make the next boot replay whatever it predates. A
 * column a later migration dropped breaks the replay, because the dump still
 * writes to it. A re-add rebuilds the backup-era table, so the pending
 * migration reshapes the data just as a live upgrade does.
 *
 * A dump recording NEWER migrations is refused instead, because restoreFromZip
 * silently skips tables the current schema lacks. With nothing pending, an
 * unknown column is corruption, so nothing is re-added and the INSERT throws.
 */

import { maxBy } from "@std/collections/max-by";
import { SCHEMA } from "#db/migrations/schema/index.ts";
import { type SqlStatement, sql, sqlName } from "#db/sql.ts";
import { mapNotNullish, uniqueBy } from "#fp";
import { requireValue } from "#shared/required-value.ts";

/** The `INSERT INTO "table" ("col", …) VALUES` prefix exportTable emits. */
const INSERT_COLUMNS = /^INSERT INTO "(\w+)" \(([^)]+)\) VALUES /;

/** The exportTable-shaped INSERTs in a dump: each statement's target table
 *  and raw quoted column list. Non-matching statements are skipped. */
const dumpInserts = (
  statements: string[],
): { table: string; columnList: string; statement: string }[] =>
  mapNotNullish((statement: string) => {
    const insert = statement.match(INSERT_COLUMNS);
    return insert
      ? {
          columnList: requireValue(insert[2], "Insert column list missing"),
          statement,
          table: requireValue(insert[1], "Insert table name missing"),
        }
      : null;
  })(statements);

const QUOTED_IDENTIFIER = /^"(\w+)"$/;

/** Column names each declared table carries in the current schema. */
const currentSchemaColumns = (): Map<string, Set<string>> =>
  new Map(
    SCHEMA.map(([name, table]) => [
      name,
      new Set(table.columns.map(([column]) => column)),
    ]),
  );

/** Parse a dump statement's quoted column list into names. Returns null if any
 *  token is not a plain quoted identifier. Hand-edited dumps then stay for the
 *  INSERT itself to reject. */
const parseColumnList = (list: string): string[] | null => {
  const tokens = list.split(", ");
  const names = mapNotNullish((token: string) => {
    const match = token.match(QUOTED_IDENTIFIER);
    return match
      ? requireValue(match[1], "Quoted column identifier missing")
      : null;
  })(tokens);
  return names.length === tokens.length ? names : null;
};

/** A migration id as a quoted SQL literal, for example
 *  '2026-07-05_first_class_images'. The date prefix keeps applied_at timestamps
 *  ('2026-07-05T14:45:07.397Z') and prose descriptions from matching. */
const MIGRATION_ID_LITERAL = /'(\d{4}-\d{2}-\d{2}_[\w-]+)'/g;

/** A migration id's date part ("YYYY-MM-DD_name" → "YYYY-MM-DD"). */
const migrationDate = (id: string): string => id.slice(0, 10);

/** How the dump's recorded schema_migrations relate to this build's. */
export type DumpMigrationState = {
  /** Recorded ids that can only come from a newer build. Dated after this
   *  build's newest migration, or dated the same with nothing pending (see
   *  dumpMigrationState). The dump must not be replayed here. Unrecognised ids
   *  dated within this build's history are tolerated: real databases carry
   *  orphaned markers from historically renamed migrations (for example
   *  2026-06-18_answer_price_modifiers), which nothing cleans up. */
  fromNewerBuild: string[];
  /** True when the dump is missing at least one of this build's migrations.
   *  The dump is older, and those migrations will replay on the next boot. */
  hasPending: boolean;
};

/** The migration ids the dump's schema_migrations INSERTs record. */
const recordedMigrationIds = (statements: string[]): Set<string> =>
  new Set(
    dumpInserts(statements)
      .filter((insert) => insert.table === "schema_migrations")
      .flatMap((insert) =>
        [...insert.statement.matchAll(MIGRATION_ID_LITERAL)].map((match) =>
          requireValue(match[1], "Migration id capture missing"),
        ),
      ),
  );

/**
 * Read the migration ids recorded in the dump's schema_migrations INSERTs and
 * relate them to this build's known ids. Ids are date-prefixed, and a new
 * migration is dated on or after the newest shipped one. A recorded id dated
 * later than every known id can only come from a newer build. An unrecognised
 * id on the newest date is ambiguous (newer same-day migration or orphaned
 * rename). It fails closed as "newer" unless the dump is missing a known
 * migration and therefore predates this build. A dump with no schema_migrations
 * statements reads as fully pending.
 */
export const dumpMigrationState = (
  statements: string[],
  knownIds: readonly string[],
): DumpMigrationState => {
  const recorded = recordedMigrationIds(statements);
  const known = new Set(knownIds);
  const newestKnownDate = migrationDate(
    requireValue(
      maxBy(["", ...knownIds], migrationDate),
      "Migration date list unexpectedly empty",
    ),
  );
  const hasPending = knownIds.some((id) => !recorded.has(id));
  const isFromNewerBuild = (id: string): boolean => {
    if (known.has(id)) return false;
    const date = migrationDate(id);
    return date > newestKnownDate || (date === newestKnownDate && !hasPending);
  };
  return {
    fromNewerBuild: [...recorded].filter(isFromNewerBuild),
    hasPending,
  };
};

/**
 * ALTER statements re-adding every column the dump writes to a declared table
 * but the current schema no longer carries. Each column is added without a
 * type so SQLite gives it BLOB affinity. SQLite stores replayed values exactly
 * as the dump's literals encode them. The pending migration that dropped the
 * column decides its fate on the next boot.
 */
export const legacyColumnRestores = (statements: string[]): SqlStatement[] => {
  const declaredColumns = currentSchemaColumns();
  const missingPairs = dumpInserts(statements).flatMap((insert) => {
    const declared = declaredColumns.get(insert.table);
    const columns = declared ? parseColumnList(insert.columnList) : null;
    if (!declared || !columns) return [];
    return columns
      .filter((column) => !declared.has(column))
      .map((column) => ({ column, table: insert.table }));
  });
  return uniqueBy(
    ({ column, table }: { column: string; table: string }) =>
      `${table}.${column}`,
  )(missingPairs).map(
    ({ column, table }) =>
      sql`ALTER TABLE "${sqlName(table)}" ADD COLUMN "${sqlName(column)}"`,
  );
};

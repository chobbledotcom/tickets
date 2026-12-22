// effects: pure
/**
 * Pure SQL statement builders and schema lookup helpers for migrations.
 */

import {
  type SqlStatement,
  sql,
  sqlCommas,
  sqlLiteral,
  sqlName,
  sqlNames,
} from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";
import { APP_SCHEMA, SCHEMA } from "./schema/index.ts";
import { ticketCountPredicateFor } from "./schema/listing-aggregates.ts";
import { TRIGGERS } from "./schema/triggers.ts";
import type { Column, Index, Schema, Table, Trigger } from "./schema/types.ts";
import type { RebuildOptions } from "./types.ts";

/** Each table's live column names, keyed by table name. */
export type LiveTables = Map<string, Set<string>>;

/** Parameters for building table rebuild DDL statements. */
export type RebuildParams = RebuildOptions & {
  columns: readonly Column[];
  copyColumns?: readonly Column[];
  sourceExists?: boolean;
  tableName: string;
  tmpName?: string;
};

/** Build the idempotent CREATE INDEX statement for a declared index. */
export const createIndexSql = (tableName: string, idx: Index): SqlStatement =>
  sql`CREATE ${idx.unique ? sql`UNIQUE ` : sql``}INDEX IF NOT EXISTS ${sqlName(
    idx.name,
  )} ON ${sqlName(tableName)}(${sqlNames(idx.columns)})${
    idx.where === undefined ? sql`` : sql` WHERE ${idx.where}`
  }`;

/** Extract lower-cased SQL identifiers the way SQLite matches case. */
export const schemaSqlIdentifiers = (statement: string): Set<string> =>
  new Set(
    (statement.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map((name) =>
      name.toLowerCase(),
    ),
  );

/** Return every table column an index definition reads, including its predicate. */
export const columnsUsedByIndex = (index: Index, table: Table): string[] => {
  const predicateNames = schemaSqlIdentifiers(index.where?.sql ?? "");
  return [
    ...new Set([
      ...index.columns,
      ...table.columns
        .map(([column]) => column)
        .filter((column) => predicateNames.has(column.toLowerCase())),
    ]),
  ];
};

/** Look up a table in the declared schema, throwing if unknown. */
export const currentSchemaTable = (tableName: string): Table => {
  const table = SCHEMA.find(([name]) => name === tableName)?.[1];
  if (!table) throw new Error(`Unknown schema table ${tableName}`);
  return table;
};

/** Filter declared columns for `tableName` to those present in `existingColumns`. */
export const currentSchemaColumnsPresentIn = (
  tableName: string,
  existingColumns: Set<string>,
): Column[] =>
  currentSchemaTable(tableName).columns.filter(([column]) =>
    existingColumns.has(column),
  );

const copyExpressionFor = ([column, type]: Column): SqlStatement => {
  const defaultValue = type.sql.match(/DEFAULT\s+'([^']*)'/i)?.[1];
  return defaultValue !== undefined
    ? sql`COALESCE(${sqlName(column)}, ${sqlLiteral(defaultValue)})`
    : sqlName(column);
};

/** Format column names and SQL types for a CREATE TABLE statement. */
const columnDefinitions = (columns: readonly Column[]): SqlStatement =>
  sqlCommas(columns.map(([column, type]) => sql`${sqlName(column)} ${type}`));

/**
 * Build the ordered DDL statements that rebuild a table from a column list.
 * Stages a new table, copies rows, drops the old table, and renames the stage.
 */
export const rebuildStatements = ({
  columns,
  copyColumns = columns,
  preserveSequence,
  sourceExists = true,
  tableName,
  tmpName = `${tableName}_new`,
}: RebuildParams): SqlStatement[] => {
  const source = sqlName(tableName);
  const staged = sqlName(tmpName);
  return [
    sql`DROP TABLE IF EXISTS ${staged}`,
    sql`CREATE TABLE ${staged} (${columnDefinitions(columns)})`,
    // Reserve deleted ids before SQLite assigns any ids in the new table.
    ...(preserveSequence
      ? [
          sql`INSERT INTO sqlite_sequence (name, seq)
              SELECT ${tmpName}, seq FROM sqlite_sequence WHERE name = ${tableName}`,
        ]
      : []),
    ...(sourceExists && copyColumns.length > 0
      ? [
          sql`INSERT INTO ${staged} (${sqlNames(
            copyColumns.map(([column]) => column),
          )}) SELECT ${sqlCommas(copyColumns.map(copyExpressionFor))} FROM ${source}`,
        ]
      : []),
    sql`DROP TABLE ${sourceExists ? sql`` : sql`IF EXISTS `}${source}`,
    sql`ALTER TABLE ${staged} RENAME TO ${source}`,
  ];
};

/** Return every declared trigger whose definition reads `tableName`. */
export const triggersDependingOn = (tableName: string): Trigger[] =>
  TRIGGERS.filter((trigger) => tableName in trigger.uses);

const liveColumnsForTriggerDependency = (
  dependency: string,
  liveTables: LiveTables,
  rebuildingTable?: string,
): Set<string> | undefined =>
  dependency === rebuildingTable
    ? new Set(currentSchemaTable(dependency).columns.map(([column]) => column))
    : liveTables.get(dependency);

/** True when every table and column a trigger reads exists in `liveTables`. */
export const canCreateTrigger = (
  trigger: Trigger,
  liveTables: LiveTables,
  rebuildingTable?: string,
): boolean =>
  Object.entries(trigger.uses).every(([dependency, requiredColumns]) => {
    const columns = liveColumnsForTriggerDependency(
      dependency,
      liveTables,
      rebuildingTable,
    );
    return (
      columns !== undefined &&
      requiredColumns.every((column) => columns.has(column))
    );
  });

/** Return the declared column names for an application schema table. */
export const getAppSchemaColumns = (tableName: string): Set<string> =>
  new Set(
    requireValue(
      APP_SCHEMA.find(([n]) => n === tableName),
      `unknown app schema table ${tableName}`,
    )[1].columns.map(([c]) => c),
  );

/** Build the CREATE TABLE IF NOT EXISTS statement for one schema entry. */
export const createTableSql = ([name, table]: Schema[number]): SqlStatement =>
  sql`CREATE TABLE IF NOT EXISTS ${sqlName(name)} (${columnDefinitions(
    table.columns,
  )})`;

/**
 * Build every CREATE TABLE and CREATE INDEX statement for the full schema.
 * Derived purely from the schema declaration with no database reads.
 */
export const fullSchemaCreateStatements = (): SqlStatement[] =>
  SCHEMA.flatMap(([name, table]) => [
    createTableSql([name, table]),
    ...(table.indexes ?? []).map((index) => createIndexSql(name, index)),
  ]);

/** Return the subset of SCHEMA named by `tableNames`, validating each name. */
export const scopedSchema = (
  tableNames: readonly string[],
): Schema[number][] => {
  const wanted = new Set(tableNames);
  return SCHEMA.filter(([name]) => {
    if (!wanted.has(name)) return false;
    currentSchemaTable(name);
    return true;
  });
};

/** Recompute listing aggregate columns using the current attendee schema. */
export const BACKFILL_LISTING_AGGREGATES_SQL = sql`UPDATE listings SET
       booked_quantity = COALESCE(
         (SELECT SUM(quantity) FROM listing_attendees WHERE listing_id = listings.id), 0),
       tickets_count = COALESCE(
         (SELECT COUNT(*) FROM listing_attendees WHERE listing_id = listings.id AND ${ticketCountPredicateFor(
           sql`quantity`,
           sql`attendee_id`,
         )}), 0)`;

const BACKFILL_LEGACY_LISTING_AGGREGATES_SQL = sql`UPDATE listings SET
       booked_quantity = COALESCE(
         (SELECT SUM(quantity) FROM listing_attendees WHERE listing_id = listings.id), 0),
       tickets_count = COALESCE(
         (SELECT COUNT(*) FROM listing_attendees WHERE listing_id = listings.id AND quantity > 0), 0)`;

/** Backfill SQL statements keyed by current versus legacy attendee schema. */
export const BACKFILL_LISTING_AGGREGATES_SQL_BY_SCHEMA = {
  current: BACKFILL_LISTING_AGGREGATES_SQL,
  legacy: BACKFILL_LEGACY_LISTING_AGGREGATES_SQL,
};

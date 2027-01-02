import {
  executeBatch,
  executeScript,
  getDb,
  queryBatchPrimary,
  withTransaction,
} from "#db/client.ts";
import { stringColumnSet } from "#db/query.ts";
import { type SqlStatement, sql, sqlName } from "#db/sql.ts";
import { mapMapValues } from "#shared/fp/records.ts";
import { logDebug } from "#shared/logger/index.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  backfillAnswerAggregates,
  backfillModifierAggregates,
} from "./aggregate-backfills.ts";
import { pragmaRows } from "./live-schema.ts";
import { APP_SCHEMA, SCHEMA } from "./schema/index.ts";
import { TRIGGERS } from "./schema/triggers.ts";
import {
  assertColumnsPresent,
  assertLiveTableColumns,
} from "./schema-assertions.ts";
import {
  BACKFILL_LISTING_AGGREGATES_SQL_BY_SCHEMA,
  canCreateTrigger,
  columnsUsedByIndex,
  createIndexSql,
  createTableSql,
  currentSchemaColumnsPresentIn,
  currentSchemaTable,
  getAppSchemaColumns,
  type LiveTables,
  type RebuildParams,
  rebuildStatements,
  scopedSchema,
  triggersDependingOn,
} from "./schema-sql.ts";
import type { RebuildOptions, SchemaApplyScope } from "./types.ts";

/** Run an idempotent migration — swallows expected "already done" errors. */
export const runMigration = async (statement: SqlStatement): Promise<void> => {
  try {
    await getDb().execute(statement);
  } catch (e) {
    const msg = String(e);
    // Expected when re-running on an already-migrated DB or racing another
    // isolate through an idempotent DDL statement.
    if (msg.includes("already exists") || msg.includes("duplicate")) {
      return;
    }
    logDebug("Migration", `Error: ${msg} — SQL: ${statement.sql.slice(0, 80)}`);
    throw e;
  }
};

/** Get the set of existing column names for a table. */
export const getExistingColumns = async (table: string): Promise<Set<string>> =>
  stringColumnSet(await pragmaRows("table_info", table), "name");

export const tableExists = async (table: string): Promise<boolean> => {
  const result = await getDb().execute(
    sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}`,
  );
  return result.rows.length > 0;
};

/** Live schema snapshot: every table's columns, every index, every trigger. */
export type LiveSchema = {
  /** table name -> set of its column names */
  tables: LiveTables;
  /** all index names present (including sqlite_autoindex_*) */
  indexes: Set<string>;
  /** all trigger names present */
  triggers: Set<string>;
};

/**
 * Snapshot live tables, indexes, and triggers in one primary read batch.
 * Pinned to the primary so recently applied DDL is always visible.
 */
export const snapshotLiveSchema = async (): Promise<LiveSchema> => {
  const [columns, indexRows, triggerRows] = await queryBatchPrimary([
    sql`SELECT master.name AS tbl, tableInfo.name AS col FROM sqlite_master AS master JOIN pragma_table_info(master.name) AS tableInfo WHERE master.type = 'table'`,
    sql`SELECT name FROM sqlite_master WHERE type = 'index'`,
    sql`SELECT name FROM sqlite_master WHERE type = 'trigger'`,
  ]);

  const tables = mapMapValues(
    Map.groupBy(
      requireValue(columns, "live table columns query failed").rows,
      (row) => String(row.tbl),
    ),
    (tableRows) => new Set(tableRows.map((row) => String(row.col))),
  );

  const indexes = stringColumnSet(
    requireValue(indexRows, "live index names query failed").rows,
    "name",
  );
  const triggers = stringColumnSet(
    requireValue(triggerRows, "live trigger names query failed").rows,
    "name",
  );
  return { indexes, tables, triggers };
};

/** Build a sync or verify step that loads its live-schema probe once. */
const stepUsing =
  <Probe>(loadProbe: () => Promise<Probe>) =>
  (work: (probe: Probe) => Promise<void>) =>
  async (): Promise<void> =>
    work(await loadProbe());

const fromLiveSchema = stepUsing(snapshotLiveSchema);

const fromAttendeeColumns = stepUsing(() => getExistingColumns("attendees"));

export const rebuildTableWithColumns = async (
  params: RebuildParams,
): Promise<void> => {
  await executeBatch(rebuildStatements(params));
};

/**
 * Rebuild one table along with its indexes and triggers in one transaction.
 * Tables holding foreign keys to this table must be recreated first.
 */
export const recreateTable = async (
  tableName: string,
  options?: RebuildOptions,
): Promise<void> => {
  const tableSchema = currentSchemaTable(tableName);
  const live = await snapshotLiveSchema();
  const copyColumns = currentSchemaColumnsPresentIn(
    tableName,
    live.tables.get(tableName) ?? new Set(),
  );
  const dependentTriggers = triggersDependingOn(tableName);
  const liveDependentTriggerNames = new Set(
    dependentTriggers
      .filter((trigger) => live.triggers.has(trigger.name))
      .map((trigger) => trigger.name),
  );
  const statements = [
    ...dependentTriggers.map(
      (trigger) => sql`DROP TRIGGER IF EXISTS ${sqlName(trigger.name)}`,
    ),
    ...rebuildStatements({
      ...options,
      columns: tableSchema.columns,
      copyColumns,
      sourceExists: live.tables.has(tableName),
      tableName,
    }),
    ...(tableSchema.indexes ?? []).map((idx) => createIndexSql(tableName, idx)),
    // Restore triggers on this table and dependent tables in the same transaction.
    ...TRIGGERS.filter(
      (trg) =>
        (trg.table === tableName || liveDependentTriggerNames.has(trg.name)) &&
        canCreateTrigger(trg, live.tables, tableName),
    ).map((trg) => trg.sql),
  ];
  await withTransaction(async (tx) => {
    await tx.batch(statements);
  });
};

const requireColumns = (
  table: string,
  existing: Set<string>,
  required: string[],
): void => assertColumnsPresent("legacy", table, existing, required);

const backfillListingAttendees = fromAttendeeColumns(
  async (attendeeColumns) => {
    if (!attendeeColumns.has("listing_id")) {
      logDebug(
        "Migration",
        "attendees.listing_id is absent, skipping listing_attendees backfill",
      );
      return;
    }

    requireColumns("attendees", attendeeColumns, [
      "id",
      "listing_id",
      "date",
      "quantity",
      "checked_in_v2",
      "attachment_downloads",
    ]);
    requireColumns(
      "listing_attendees",
      await getExistingColumns("listing_attendees"),
      [
        "listing_id",
        "attendee_id",
        "start_at",
        "end_at",
        "quantity",
        "checked_in",
        "attachment_downloads",
      ],
    );

    await getDb().execute(
      sql`INSERT OR IGNORE INTO listing_attendees (listing_id, attendee_id, start_at, end_at, quantity, checked_in, attachment_downloads)
     SELECT listing_id, id,
       CASE WHEN date IS NOT NULL THEN date || 'T00:00:00Z' ELSE NULL END,
       CASE WHEN date IS NOT NULL THEN DATE(date, '+1 day') || 'T00:00:00Z' ELSE NULL END,
       quantity, CASE WHEN checked_in_v2 = '1' AND quantity > 0 THEN quantity ELSE 0 END,
       attachment_downloads
     FROM attendees
     WHERE id NOT IN (SELECT attendee_id FROM listing_attendees)`,
    );
  },
);

/** Drop legacy columns from attendees by recreating dependent tables first. */
const dropDeprecatedAttendeeColumns = fromAttendeeColumns(async (cols) => {
  const expected = getAppSchemaColumns("attendees");
  const hasLegacy = [...cols].some((c) => !expected.has(c));
  if (!hasLegacy) {
    logDebug(
      "Migration",
      "attendees has no legacy columns, skipping table recreation",
    );
    return;
  }
  logDebug("Migration", "Recreating listing_attendees (removing FKs)...");
  await recreateTable("listing_attendees");
  logDebug("Migration", "Recreating processed_payments (removing FKs)...");
  await recreateTable("processed_payments");
  logDebug("Migration", "Recreating attendee_answers (removing FKs)...");
  await recreateTable("attendee_answers");
  logDebug(
    "Migration",
    "Recreating attendees (dropping deprecated columns)...",
  );
  await recreateTable("attendees");
  logDebug("Migration", "Table recreation complete.");
});

export const applySchemaChanges = async (
  scope?: SchemaApplyScope,
): Promise<void> => {
  const live = await snapshotLiveSchema();
  const schema = scope ? scopedSchema(scope.tables) : SCHEMA;
  const creates = schema
    .filter(([name]) => !live.tables.has(name))
    .map(createTableSql);
  const alters = schema.flatMap(([name, table]) => {
    const existing = live.tables.get(name);
    if (!existing) return [];
    return table.columns
      .filter(([col]) => !existing.has(col))
      .map(
        ([col, type]) =>
          sql`ALTER TABLE ${sqlName(name)} ADD COLUMN ${sqlName(col)} ${type}`,
      );
  });
  // Batch missing-table CREATEs to stay within the edge subrequest cap.
  // Run ALTER ADD COLUMN via runMigration so concurrent races are ignored.
  if (creates.length > 0) await executeBatch(creates);
  for (const statement of alters) {
    await runMigration(statement);
  }
};

const applySchemaDiff = async (
  existing: ReadonlySet<string>,
  declared: readonly { name: string }[],
  creates: SqlStatement[],
  plan: {
    prefix: string;
    drop: (name: string) => SqlStatement;
    run: (statements: SqlStatement[]) => Promise<void>;
  },
) => {
  const declaredNames = new Set(declared.map(({ name }) => name));
  const drops = [...existing]
    .filter((name) => name.startsWith(plan.prefix) && !declaredNames.has(name))
    .map(plan.drop);
  const statements = [...creates, ...drops];
  if (statements.length > 0) await plan.run(statements);
};

/** Create missing indexes and drop legacy project-owned indexes. */
export const syncIndexes: () => Promise<void> = fromLiveSchema(async (live) => {
  const declared = SCHEMA.flatMap(([tableName, table]) =>
    (table.indexes ?? []).map((idx) => ({
      name: idx.name,
      requiredColumns: columnsUsedByIndex(idx, table),
      sql: createIndexSql(tableName, idx),
      tableName,
    })),
  );

  const creates = declared
    .filter((d) => {
      const columns = live.tables.get(d.tableName);
      return (
        columns !== undefined &&
        d.requiredColumns.every((column) => columns.has(column)) &&
        !live.indexes.has(d.name)
      );
    })
    .map((d) => d.sql);

  await applySchemaDiff(live.indexes, declared, creates, {
    drop: (name) => sql`DROP INDEX IF EXISTS ${sqlName(name)}`,
    prefix: "idx_",
    run: executeBatch,
  });
});

/** Keep compound trigger bodies intact in one round trip, as on restore. */
export const syncTriggers: () => Promise<void> = fromLiveSchema(
  async (live) => {
    const creates = TRIGGERS.filter(
      (trigger) =>
        !live.triggers.has(trigger.name) &&
        canCreateTrigger(trigger, live.tables),
    ).map((trigger) => trigger.sql);
    await applySchemaDiff(live.triggers, TRIGGERS, creates, {
      drop: (name) => sql`DROP TRIGGER IF EXISTS ${sqlName(name)}`,
      prefix: "trg_",
      run: executeScript,
    });
  },
);

export const backfillListingAggregates: () => Promise<void> =
  fromAttendeeColumns(async (attendeeColumns) => {
    await getDb().execute(
      attendeeColumns.has("kind")
        ? BACKFILL_LISTING_AGGREGATES_SQL_BY_SCHEMA.current
        : BACKFILL_LISTING_AGGREGATES_SQL_BY_SCHEMA.legacy,
    );
  });

export const verifyCurrentAppSchema: () => Promise<void> = fromLiveSchema(
  async (live) => {
    for (const [name, table] of APP_SCHEMA) {
      assertLiveTableColumns(
        "appSchema",
        live,
        name,
        table.columns.map(([col]) => col),
      );

      for (const index of table.indexes ?? []) {
        if (!live.indexes.has(index.name)) {
          throw new Error(
            `Database schema verification failed: missing index ${index.name}`,
          );
        }
      }
    }

    for (const trigger of TRIGGERS) {
      if (!live.triggers.has(trigger.name)) {
        throw new Error(
          `Database schema verification failed: missing trigger ${trigger.name}`,
        );
      }
    }
  },
);

export const syncCurrentSchema = async (
  repairLegacySchemaRenames?: () => Promise<void>,
): Promise<void> => {
  if (repairLegacySchemaRenames) {
    logDebug(
      "Migration",
      "Step 0: repairing legacy schema renames before schema apply...",
    );
    await repairLegacySchemaRenames();
  }

  const steps: readonly [string, () => Promise<void>][] = [
    ["Step 1: applying schema changes...", applySchemaChanges],
    ["Step 2: syncing indexes...", syncIndexes],
    ["Step 3: backfilling listing_attendees...", backfillListingAttendees],
    [
      "Step 4: dropping deprecated attendee columns...",
      dropDeprecatedAttendeeColumns,
    ],
    ["Step 5: syncing triggers...", syncTriggers],
    ["Step 6: backfilling listing aggregates...", backfillListingAggregates],
    ["Step 7: backfilling modifier aggregates...", backfillModifierAggregates],
    ["Step 8: backfilling answer aggregates...", backfillAnswerAggregates],
  ];
  for (const [label, run] of steps) {
    logDebug("Migration", label);
    await run();
  }
};

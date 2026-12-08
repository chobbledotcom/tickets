// effects: pure
/** Assembles the ordered schema and computes its identity hash. */

import { isSqlStatement } from "#db/sql.ts";
import { paymentTables } from "./payments/index.ts";
import { attendeeTables } from "./tables-attendees.ts";
import { catalogTables } from "./tables-catalog.ts";
import { contentTables } from "./tables-content.ts";
import { coreTables } from "./tables-core.ts";
import { externalSourceTables } from "./tables-external-sources.ts";
import { invoiceTables } from "./tables-invoices.ts";
import { questionTables } from "./tables-questions.ts";
import { stockTables } from "./tables-stock.ts";
import { taxTables } from "./tables-tax.ts";
import { TRIGGERS } from "./triggers.ts";
import { declaredTables, type Schema } from "./types.ts";
import { SCHEMA_MIGRATIONS_TABLE } from "./version.ts";

// Schema (ordered: tables with no FK deps first). Concatenating the groups in
// this order reproduces the original FK-dependency sequence exactly, so the
// schema hash is unchanged from the single-file declaration.
export const TYPED_SCHEMA = declaredTables([
  ...coreTables,
  ...attendeeTables,
  ...catalogTables,
  ...questionTables,
  ...contentTables,
  ...paymentTables,
  ...invoiceTables,
  ...taxTables,
  ...externalSourceTables,
  ...stockTables,
]);

/** Every declared table, as the migrations read it. */
export const SCHEMA: Schema = TYPED_SCHEMA;

/** Ordered table names — matches FK dependency order (parents before children) */
export const SCHEMA_TABLE_NAMES: readonly string[] = SCHEMA.map(
  ([name]) => name,
);

// ─── Schema hash (auto-detects changes even when LATEST_UPDATE is not bumped) ──

/** DJB2 hash — deterministic, fast, good enough for change detection. Even if
 *  LATEST_UPDATE stays the same, a schema change still moves the hash. */
const djb2 = (str: string): string => {
  const hash = str
    .split("")
    .reduce((sum, char) => ((sum << 5) + sum + char.charCodeAt(0)) | 0, 5381);
  return (hash >>> 0).toString(36);
};

export const APP_SCHEMA = SCHEMA.filter(
  ([name]) => name !== SCHEMA_MIGRATIONS_TABLE,
);

// Triggers join the hash input so changing a trigger's SQL re-runs migrations
// even if no column/index changed (the same safety net columns already have).
/** The hash input holds each statement as its SQL text alone. */
const statementAsText = (_key: string, value: unknown): unknown =>
  isSqlStatement(value) ? value.sql : value;

export const SCHEMA_HASH = djb2(
  JSON.stringify([APP_SCHEMA, TRIGGERS], statementAsText),
);

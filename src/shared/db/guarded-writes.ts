/**
 * Writes that a guard can refuse: a guard row that aborts a batch, and a write
 * that reports whether it changed a row.
 */

import { execute, type TxScope } from "#db/client.ts";
import { notNullGuardFailureAt } from "#db/query.ts";
import { type SqlStatement, sql } from "#db/sql.ts";

export const isBookingWriteGuardFailure = notNullGuardFailureAt(
  "listing_attendees.listing_id",
);

/** A guard that aborts its batch unless a condition holds. It inserts `row`,
 * which holds a NULL that `target` refuses, when the condition fails. */
export const abortUnless =
  (target: SqlStatement, row: SqlStatement) =>
  (condition: SqlStatement): SqlStatement =>
    sql`INSERT INTO ${target} SELECT ${row} WHERE NOT (${condition})`;

/** Run a guarded write inside an open transaction and report whether it
 * changed a row. Zero rows means that the guard refused the write. */
export const executeChangedRowIn = async (
  tx: Pick<TxScope, "execute">,
  statement: SqlStatement,
): Promise<boolean> => (await tx.execute(statement)).rowsAffected > 0;

/** Run a guarded write and report whether it changed a row. Zero rows means
 * that the guard refused the write: a replay, a race, or a row in another
 * state. */
export const executeChangedRow = (statement: SqlStatement): Promise<boolean> =>
  executeChangedRowIn({ execute }, statement);

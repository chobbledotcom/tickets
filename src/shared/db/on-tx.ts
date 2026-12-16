/**
 * Statement runners that route through an optional open write transaction,
 * falling back to the top-level client when no transaction is active.
 */

import type { ResultSet } from "@libsql/client";
import {
  execute,
  executeBatch,
  queryAll,
  resultRows,
  type TxScope,
} from "#db/client.ts";
import type { Read, SqlStatement } from "#db/sql.ts";
import { sumOf } from "#fp";

/** Query all rows through `tx` when present, or the top-level client otherwise. */
export const queryAllOn = async <T>(
  statement: Read<T>,
  tx?: TxScope,
): Promise<T[]> =>
  tx === undefined
    ? queryAll<T>(statement)
    : resultRows<T>(await tx.execute(statement));

type QueryOneOn = <T>(statement: Read<T>, tx?: TxScope) => Promise<T | null>;

/** Query the first row through `tx` when present, or null when absent. */
export const queryOneOn: QueryOneOn = async (statement, tx) =>
  (await queryAllOn(statement, tx))[0] ?? null;

/** Execute one statement through `tx` when present, or the top-level client. */
export const executeOn = (
  statement: SqlStatement,
  tx?: TxScope,
): Promise<ResultSet> =>
  tx === undefined ? execute(statement) : tx.execute(statement);

/** Execute a statement batch through `tx` when present, or the top-level client. */
export const executeBatchOn = async (
  statements: SqlStatement[],
  tx?: TxScope,
): Promise<void> => {
  if (tx === undefined) {
    await executeBatch(statements);
  } else {
    await tx.batch(statements);
  }
};

/** Sum `rowsAffected` across a batch of execution results. */
export const totalRowsAffected = sumOf(
  (result: { readonly rowsAffected: number }) => result.rowsAffected,
);

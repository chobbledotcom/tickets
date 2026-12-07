import { resultRows, type TxScope } from "#db/client.ts";
import { type SqlStatement, sql, sqlList, sqlName } from "#db/sql.ts";
import { idSet } from "#shared/fp-records.ts";

export {
  refuseTheWriteOn,
  refusingTheWriteOn,
  TransactionValidationError,
} from "#db/transaction-error.ts";

/** Runs a transaction-local ID lookup for one deduplicated input set. */
export const txIdSet = async (
  tx: TxScope,
  ids: readonly number[],
  toStatement: (uniqueIds: number[]) => SqlStatement,
): Promise<Set<number>> => {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const rows = resultRows<{ id: number }>(
    await tx.execute(toStatement(unique)),
  );
  return idSet(rows);
};

/** A txIdSet lookup of one table's id column, bounded to the submitted ids.
 * `tail` carries any extra WHERE conditions after the id match. */
export const txIdSetInTable =
  (table: string, tail: SqlStatement = sql``) =>
  async (tx: TxScope, ids: readonly number[]): Promise<Set<number>> =>
    txIdSet(
      tx,
      ids,
      (uniqueIds) =>
        sql`SELECT id FROM ${sqlName(table)} WHERE id IN (${sqlList(uniqueIds)})${tail}`,
    );

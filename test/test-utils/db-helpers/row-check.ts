/** A hook on the read that `hasRow` runs, so a test can make the row go at
 *  that exact moment. */

import type { ResultSet } from "@libsql/client";
import { stub } from "@std/testing/mock";
import { getDb } from "#db/client.ts";
import { recordsOf } from "#db/record-table.ts";
import type { TableHandle, TableWithId } from "#db/select/tables.ts";
import { mapSequential } from "#fp";

/** Replace a database read at a specific point without changing the writer. */
export const aroundDbRead = (
  matches: (statement: string) => boolean,
  around: (read: () => Promise<ResultSet>) => Promise<ResultSet>,
) => {
  const db = getDb();
  const realExecute = db.execute.bind(db);
  const realBatch = db.batch.bind(db);
  const runOne: typeof realExecute = (statement) => {
    const run = () => realExecute(statement);
    return matches(statement.sql) ? around(run) : run();
  };
  const executeStub = stub(db, "execute", runOne);
  const batchStub = stub(db, "batch", (statements, mode) =>
    mode === "read" && statements.some((statement) => matches(statement.sql))
      ? mapSequential(runOne)(statements)
      : realBatch(statements, mode),
  );
  return {
    [Symbol.dispose]: () => {
      executeStub.restore();
      batchStub.restore();
    },
  };
};

/** Run `around` in place of each check that the row exists. */
export const aroundRowCheck = <Name extends TableWithId>(
  table: TableHandle<Name>,
  id: number,
  around: (check: () => Promise<ResultSet>) => Promise<ResultSet>,
) => {
  const rowCheck = recordsOf(table).byId(id).probe().sql;
  return aroundDbRead((statement) => statement === rowCheck, around);
};

/** Force every database transaction opened in scope to throw `message`. */
export const failDbTransactions = (message: string) =>
  stub(getDb(), "transaction", () => {
    throw new Error(message);
  });

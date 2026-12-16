import type { Client, ResultSet, Row, Value } from "@libsql/client";

/**
 * A ResultSet answering with the given plain rows (and affected count). libsql
 * types its rows as a Record/ArrayLike hybrid, so each record is overlaid on an
 * empty array before entering the Row type.
 */
export const stubResultSet = (
  rows: Record<string, unknown>[],
  rowsAffected = 0,
): ResultSet => {
  const result: Partial<ResultSet> = {
    columns: [],
    columnTypes: [],
    lastInsertRowid: undefined,
    rows: rows.map((record) => Object.assign([] as Value[], record) as Row),
    rowsAffected,
  };
  return result as ResultSet;
};

/** A minimal libsql ResultSet for stubbed execute/batch calls. */
export const emptyResultSet = (): ResultSet => stubResultSet([]);

/**
 * A database client standing in for the guarded client a test installs with
 * `setDb`. The test names only the members its exercised path calls, so an
 * omitted member stays absent. The one unsafe cast lives here, not at every
 * call site.
 */
export const stubClient = (members: Partial<Client>): Client =>
  members as Client;

/** One simulated driver call, either a native read or a transactional write. */
export const stubStatementClient = (run: () => Promise<ResultSet>): Client =>
  stubClient({
    batch: async () => [await run(), emptyResultSet()],
    execute: run,
  });

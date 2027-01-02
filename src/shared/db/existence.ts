import { queryAll } from "#db/client.ts";
import {
  cachedReadPart,
  type PagePart,
  projectPart,
} from "#db/fill-together.ts";
import type { TableName } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { registerTableInvalidation } from "#shared/cache/registry.ts";
import { requestCache } from "#shared/request/cache.ts";

/** A cached "does this table hold a row?" probe as a batched page part. A write
 *  to the table clears the answer. */
export const existenceProbe = (
  table: TableName,
  statement: SqlStatement,
): (() => PagePart<boolean>) => {
  const cache = requestCache(() => queryAll<{ id: number }>(statement));
  registerTableInvalidation([table], cache.invalidate);
  return () =>
    projectPart(cachedReadPart(statement, cache), (rows) => rows.length > 0);
};

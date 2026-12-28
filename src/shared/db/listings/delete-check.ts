import { queryOnePrimary, resultRows, type TxScope } from "#db/client.ts";
import {
  type PagePart,
  primaryPageExists,
  projectPart,
} from "#db/fill-together.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  typedSql,
} from "#db/sql.ts";

/** The probe for a stock item or pool linked to the listing. */
export const listingStockProbeStatement = (listingId: number) => {
  const items = from(tables.stock_item_listings).where({ listingId });
  const pools = from(tables.stock_pool_listings).where({ listingId });
  return typedSql<RowsStatement<Record<string, unknown>>>(
    sql`SELECT 1 WHERE ${items.exists()} OR ${pools.exists()}`,
  );
};

/** A listing delete check can use the write transaction. */
export type ListingCheck = (
  listingId: number,
  tx?: TxScope,
) => Promise<string | null>;

/** A listing delete rule usable both inside a write transaction and inside a
 * batched page read. */
export type ListingDeleteRule = {
  readonly check: ListingCheck;
  readonly part: (listingId: number) => PagePart<string | null>;
};

/** Refuse while the query finds a row for the listing. */
export const refusalWhileRows = (
  read: (listingId: number) => SqlStatement,
  message: () => string,
): ListingDeleteRule => ({
  check: async (listingId, tx) => {
    const probe = read(listingId);
    const found =
      tx === undefined
        ? (await queryOnePrimary(probe)) !== null
        : resultRows(await tx.execute(probe)).length > 0;
    return found ? message() : null;
  },
  part: (listingId) =>
    projectPart(primaryPageExists(read(listingId)), (found) =>
      found ? message() : null,
    ),
});

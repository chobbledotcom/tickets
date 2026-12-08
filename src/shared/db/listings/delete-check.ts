import { queryOnePrimary, resultRows, type TxScope } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";

/** A listing delete check can use the write transaction. */
export type ListingCheck = (
  listingId: number,
  tx?: TxScope,
) => Promise<string | null>;

/** Refuse while the query finds a row for the listing. */
export const refusalWhileRows =
  (
    read: (listingId: number) => SqlStatement,
    message: () => string,
  ): ListingCheck =>
  async (listingId, tx) => {
    const probe = read(listingId);
    const found =
      tx === undefined
        ? (await queryOnePrimary(probe)) !== null
        : resultRows(await tx.execute(probe)).length > 0;
    return found ? message() : null;
  };

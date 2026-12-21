import { measuresPart } from "#accounting/measure-reads.ts";
import { balanceIn, oneAccount } from "#accounting/projection-sql.ts";
import { emptyRange } from "#accounting/range.ts";
import type { AccountRef } from "#shared/ledger/types.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

/** Balance of one account: money in as the destination, less money out as
 *  the source. Zero when the account has no transfers. */
export const accountBalance = async (acct: AccountRef): Promise<number> => {
  const balance = balanceIn(oneAccount(acct.type, acct.id));
  const totals = await readTestPart(measuresPart({ balance }, emptyRange));
  return totals.balance;
};

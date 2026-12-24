import { COST, REVENUE } from "#accounting/accounts.ts";
import {
  figureOf,
  incomeParts,
  recognisedIncomeOf,
} from "#accounting/figures.ts";
import { measuresPart } from "#accounting/measure-reads.ts";
import {
  type Accounts,
  accountsAmong,
  accountsInQuery,
  balanceIn,
  countOf,
  some,
  touching,
} from "#accounting/projection-sql.ts";
import type { LedgerRange } from "#accounting/range.ts";
import { literal, type ValuesStatement } from "#db/select/expression.ts";

export type ListingMoneyTotals = {
  externalCosts: number;
  externalIncome: number;
  grossSales: number;
  manualAdjustments: number;
  netBalance: number;
  recognisedIncome: number;
  refunds: number;
  servicingCosts: number;
  transferCount: number;
};

/** The full money breakdown for one-or-many listings inside a range, in one
 * pass over the ledger. Revenue account movements and service-event cost
 * account movements stay separate: `netBalance` is only the selected revenue
 * accounts' balance, while callers that report profit subtract
 * `servicingCosts` themselves. */
const measuresFrom = (revenue: Accounts, cost: Accounts) => ({
  ...incomeParts(revenue),
  externalCosts: figureOf("externalCosts", revenue),
  netBalance: balanceIn(revenue),
  recognisedIncome: recognisedIncomeOf(revenue),
  refunds: figureOf("refunds", revenue),
  servicingCosts: figureOf("servicingCosts", cost),
  transferCount: countOf(some(touching(revenue), touching(cost))),
});

const listingMeasures = (listingIds: readonly number[]) => {
  const ids = listingIds.map(String);
  return measuresFrom(
    accountsAmong(literal(REVENUE), ids),
    accountsAmong(literal(COST), ids),
  );
};

export const listingMoneyTotalsPart = (
  range: LedgerRange,
  listingIds: readonly number[],
) => measuresPart(listingMeasures(listingIds), range);

/** Totals for the listing account ids that the subquery selects. */
export const listingMoneyTotalsForIdQueryPart = (
  range: LedgerRange,
  listingAccountIds: ValuesStatement<string>,
) =>
  measuresPart(
    measuresFrom(
      accountsInQuery(literal(REVENUE), listingAccountIds),
      accountsInQuery(literal(COST), listingAccountIds),
    ),
    range,
  );

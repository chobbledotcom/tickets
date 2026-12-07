// effects: pure
import type { ListingMoneyTotals } from "#accounting/listing-money-totals.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import {
  MoneySummary,
  type MoneySummaryProps,
  type MoneySummaryRow,
} from "#templates/admin/money-summary.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import type { ListingWithCount } from "#types";

const whenNonZero = (
  value: number,
  row: (value: number) => MoneySummaryRow,
): MoneySummaryRow | null => (value === 0 ? null : row(value));

const incomeBreakdownRows = (
  breakdown: ListingMoneyTotals,
  listing: ListingWithCount,
): MoneySummaryRow[] =>
  compact([
    {
      amount: breakdown.grossSales,
      label: t("listings_table.income_ledger_gross_sales"),
    },
    whenNonZero(breakdown.externalIncome, (amount) => ({
      amount,
      label: t("listings_table.income_ledger_external_income"),
    })),
    whenNonZero(breakdown.manualAdjustments, (amount) => ({
      amount,
      label: t("listings_table.income_ledger_manual_adjustments"),
    })),
    /* jscpd:ignore-start -- static ledger breakdown row table, not code */
    {
      amount: breakdown.recognisedIncome,
      label: t("listings_table.income_ledger_recognised_income"),
      signed: false,
      subtotal: true,
    },
    {
      amount: -listing.cost,
      label: t("listings_table.income_ledger_costs"),
    },
    {
      amount: listing.profit,
      label: t("listings_table.income_ledger_profit"),
      signed: false,
      subtotal: true,
    },
    {
      amount: -breakdown.refunds,
      label: t("listings_table.income_ledger_refunds"),
    },
    /* jscpd:ignore-end */
    whenNonZero(breakdown.externalCosts, (amount) => ({
      amount: -amount,
      label: t("listings_table.income_ledger_external_costs"),
    })),
    {
      amount: breakdown.netBalance - listing.cost,
      label: t("listings_table.income_ledger_net_balance"),
      signed: false,
      subtotal: true,
    },
  ]);

/** A money summary presented as its own article block on a detail page.
 * Shared by the listing income ledger and the group money summary. */
export const MoneySummaryBlock = ({
  id,
  ...summary
}: MoneySummaryProps & {
  id?: string | undefined;
}): JSX.Element => (
  <PageBlock as="article" id={id}>
    <MoneySummary {...summary} />
  </PageBlock>
);

export const ListingIncomeLedgerSection = ({
  breakdown,
  ledgerHref,
  listing,
}: {
  breakdown: ListingMoneyTotals;
  ledgerHref?: string | undefined;
  listing: ListingWithCount;
}): JSX.Element => (
  <MoneySummaryBlock
    id="income-ledger"
    ledgerHref={ledgerHref}
    ledgerLabel={t("listings_table.income_ledger_view_full")}
    note={t("listings_table.income_ledger_recognised_note")}
    rows={incomeBreakdownRows(breakdown, listing)}
    title={t("listings_table.income_ledger_legend")}
  />
);

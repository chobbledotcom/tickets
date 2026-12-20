// effects: pure
/**
 * Public "pay your remaining balance" page. PII-free: it recaps the booked
 * products and the amount due (read from plaintext data), never the customer's
 * personal details.
 */

import { t } from "#i18n";
import { formatCurrency } from "#shared/currency.ts";
import { Flash } from "#shared/forms/flash.tsx";
import type { LineItem } from "#shared/line-item.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { SaveForm } from "#templates/components/save-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { messagePublicPage, prosePage } from "./prose-page.tsx";
import { AmountLine } from "./shared.tsx";

/** What the recap shows: the buyer's lines beside the order's money. */
type BalanceRecap = {
  depositPaid: number;
  fullPrice: number;
  lines: LineItem[];
};

const orderSummaryTable = defineTable<LineItem>([
  {
    cell: (line) => line.name,
    header: () => t("public_balance.item"),
  },
  {
    cell: (line) => line.quantity,
    class: "quantity",
    header: () => t("common.qty"),
  },
]);

/** The one "pay the balance" button. It starts a checkout for the amount
 *  outstanding. The balance page and the invoice page both render it, so the
 *  label and the address cannot disagree. */
export const PayBalanceForm = ({
  amount,
  token,
}: {
  amount?: number;
  token: string;
}): JSX.Element => (
  <SaveForm
    action={`/pay/${token}`}
    class="inline"
    submitLabel={
      amount === undefined
        ? t("public_balance.pay_your_balance")
        : t("public_balance.pay_amount_now", { amount: formatCurrency(amount) })
    }
  />
);

/** A CSRF refusal must not look up the order. */
export const balanceRetryPage = (token: string, error: string): string =>
  prosePage(
    t("public_balance.pay_your_balance"),
    t("public_balance.pay_your_balance"),
  )(<Flash error={error} />, <PayBalanceForm token={token} />);

/** Recap + pay form for an outstanding balance. */
export const balancePaymentPage = (
  token: string,
  amount: number,
  recap: BalanceRecap,
  error?: string,
): string =>
  prosePage(
    t("public_balance.pay_your_balance"),
    t("public_balance.pay_your_balance"),
  )(
    <p>{t("public_balance.booking_summary")}</p>,
    <>
      <Flash error={error} />
      {renderTable(orderSummaryTable, recap.lines)}
      <AmountLine
        amount={recap.fullPrice}
        label={`${t("public_balance.full_order_price")}:`}
      />
      <AmountLine
        amount={recap.depositPaid}
        label={`${t("public_balance.already_paid")}:`}
      />
      <AmountLine
        amount={amount}
        label={`${t("public_balance.balance_due")}:`}
      />
      <PayBalanceForm amount={amount} token={token} />
    </>,
  );

/** Shown when the link is valid but there is nothing left to pay. */
export const balanceSettledPage = messagePublicPage(
  "public_balance.nothing_to_pay",
  "public_balance.nothing_to_pay",
  "public_balance.balance_settled",
);

/** Shown when the link is invalid or expired. */
export const balanceInvalidPage = messagePublicPage(
  "public_balance.link_not_valid",
  "public_balance.payment_link_invalid",
  "public_balance.link_expired_or_mistyped",
);

/** Shown when the link is valid but the booking has no bookable (quantity > 0)
 * line to pay into. This is an honest message rather than "link not valid". */
export const balanceNoItemsPage = messagePublicPage(
  "public_balance.no_tickets_title",
  "public_balance.no_tickets_heading",
  "public_balance.no_tickets_message",
);

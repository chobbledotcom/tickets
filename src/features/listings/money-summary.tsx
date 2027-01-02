// effects: pure
import { formatSignedCurrency } from "#shared/currency/index.ts";
import { Panel } from "#templates/components/dashboard.tsx";
import { colClass } from "#templates/components/table-columns.ts";

export type MoneySummaryRow = {
  amount: number;
  label: string;
  signed?: boolean;
  subtotal?: boolean;
};

const SummaryRow = ({
  amount,
  label,
  signed = true,
  subtotal = false,
}: MoneySummaryRow): JSX.Element => {
  const shown = formatSignedCurrency(amount, signed);
  return (
    <tr class={subtotal ? "breakdown-subtotal" : undefined}>
      <th>{subtotal ? <strong>{label}</strong> : label}</th>
      <td class={colClass("amount")}>
        {subtotal ? <strong>{shown}</strong> : shown}
      </td>
    </tr>
  );
};

export type MoneySummaryProps = {
  ledgerHref?: string | undefined;
  ledgerLabel: string;
  note: string;
  rows: MoneySummaryRow[];
  title: string;
};

/** A compact, shared explanation of value added, value removed, and the result. */
export const MoneySummary = ({
  ledgerHref,
  ledgerLabel,
  note,
  rows,
  title,
}: MoneySummaryProps): JSX.Element => (
  <Panel
    action={{ href: ledgerHref, label: ledgerLabel }}
    flush
    footer={<p class="muted small">{note}</p>}
    title={title}
  >
    <div class="table-scroll">
      <table class="listing-breakdown-table">
        <tbody>{rows.map(SummaryRow)}</tbody>
      </table>
    </div>
  </Panel>
);

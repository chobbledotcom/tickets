// effects: pure
import { t } from "#i18n";
import {
  adminDestinationAllowed,
  adminPath,
} from "#shared/admin-surface/index.ts";
import { formatCurrency, toMajorUnits } from "#shared/currency/index.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import { LabelledAmount } from "#templates/components/labelled-amount.tsx";
import { PriceInput } from "#templates/components/price-input.tsx";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";

const ADJUSTMENTS = {
  listingIncome: {
    current: "listings_table.adjust_income_current",
    input: { id: "income", min: "0", name: "income" },
    label: "listings_table.adjust_income_new_label",
    submit: "listings_table.adjust_income_submit",
    title: "listings_table.adjust_income",
    warning: "listings_table.adjust_income_warning",
  },
  modifierRevenue: {
    current: "modifiers.adjust_revenue_current",
    input: { id: "total_revenue", name: "totalRevenue" },
    label: "modifiers.adjust_revenue_new_label",
    submit: "modifiers.adjust_revenue_submit",
    title: "modifiers.adjust_revenue",
    warning: "modifiers.adjust_revenue_warning",
  },
} as const;

export const MoneyAdjustSection = ({
  currentValue,
  destination,
  id,
  surface,
}: {
  currentValue: number;
  destination: keyof typeof ADJUSTMENTS;
  id: number;
  surface: SurfaceViewer;
}): JSX.Element => {
  const fields = ADJUSTMENTS[destination];
  const currentLabel = t(fields.current);
  const breakdown = destination === "listingIncome" && (
    <p>
      <small>
        <a href={`${adminPath("listing", { id })}#income-ledger`}>
          {t("listings_table.income_ledger_link")}
        </a>
      </small>
    </p>
  );
  if (
    !adminDestinationAllowed(
      destination,
      surface.adminLevel,
      surface.mode,
      "POST",
    )
  ) {
    return (
      <>
        <p>
          <LabelledAmount amount={currentValue} label={currentLabel} />
        </p>
        {breakdown}
      </>
    );
  }
  return (
    <AdminSaveForm
      action={adminPath(destination, { id })}
      legend={t(fields.title)}
      submitLabel={t(fields.submit)}
    >
      <ErrorNote>{t(fields.warning)}</ErrorNote>
      <label>
        {currentLabel}
        <input disabled type="text" value={formatCurrency(currentValue)} />
      </label>
      <label for={fields.input.id}>
        {t(fields.label)}
        <PriceInput {...fields.input} value={toMajorUnits(currentValue)} />
      </label>
      {breakdown}
    </AdminSaveForm>
  );
};

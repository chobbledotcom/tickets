// effects: pure
import { formatCurrency, toMajorUnits } from "#shared/currency.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import { LabelledAmount } from "#templates/components/labelled-amount.tsx";
import { PriceInput } from "#templates/components/price-input.tsx";

export const MoneyAdjustSection = ({
  action,
  canAdjust,
  currentLabel,
  currentValue,
  inputId,
  inputLabel,
  inputMin,
  inputName = inputId,
  link,
  submitLabel,
  title,
  warning,
}: {
  action: string;
  canAdjust: boolean;
  currentLabel: string;
  currentValue: number;
  inputId: string;
  inputLabel: string;
  inputMin?: string;
  inputName?: string;
  link?: { href: string; label: string };
  submitLabel: string;
  title: string;
  warning: string;
}): JSX.Element =>
  canAdjust ? (
    <AdminSaveForm action={action} legend={title} submitLabel={submitLabel}>
      <ErrorNote>{warning}</ErrorNote>
      <label>
        {currentLabel}
        <input disabled type="text" value={formatCurrency(currentValue)} />
      </label>
      <label for={inputId}>
        {inputLabel}
        <PriceInput
          id={inputId}
          {...(inputMin ? { min: inputMin } : {})}
          name={inputName}
          value={toMajorUnits(currentValue)}
        />
      </label>
      {link && (
        <p>
          <small>
            <a href={link.href}>{link.label}</a>
          </small>
        </p>
      )}
    </AdminSaveForm>
  ) : (
    <p>
      <LabelledAmount amount={currentValue} label={currentLabel} />
    </p>
  );

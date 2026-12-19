// effects: pure
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type {
  AdminPathParams,
  AdminRecordDestinationId,
} from "#shared/admin-surface/ids.ts";
import { adminDestinationAllowed, adminPath } from "#shared/admin-surface.ts";
import { formatCurrency, toMajorUnits } from "#shared/currency.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import { LabelledAmount } from "#templates/components/labelled-amount.tsx";
import { PriceInput } from "#templates/components/price-input.tsx";

export const MoneyAdjustSection = <Id extends AdminRecordDestinationId>({
  currentLabel,
  currentValue,
  destination,
  inputId,
  inputLabel,
  inputMin,
  inputName = inputId,
  link,
  recordId,
  submitLabel,
  surface,
  title,
  warning,
}: {
  currentLabel: string;
  currentValue: number;
  destination: Id;
  inputId: string;
  inputLabel: string;
  inputMin?: string;
  inputName?: string;
  link?: { href: string; label: string };
  recordId: number;
  submitLabel: string;
  surface: AdminSurfaceContext;
  title: string;
  warning: string;
}): JSX.Element =>
  adminDestinationAllowed(destination, surface) ? (
    <AdminSaveForm
      action={adminPath(destination, { id: recordId } as AdminPathParams<Id>)}
      legend={title}
      submitLabel={submitLabel}
    >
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

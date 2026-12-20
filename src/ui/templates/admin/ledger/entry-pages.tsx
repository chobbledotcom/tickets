import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import {
  TAX_ORDER_FIELD,
  TAX_REVISION_FIELD,
} from "#routes/admin/ledger/taxed-charges.ts";
import { formatCurrency } from "#shared/currency.ts";
import { formatDateLongLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { getSavedFormData, savedFormValue } from "#shared/forms/saved-data.ts";
import type { AccountRef, Transfer } from "#shared/ledger/types.ts";
import type { TaxedOrder } from "#shared/tax/charges.ts";
import { taxRatePercent } from "#shared/tax/types.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  defineLedgerEntryAddForm,
  type LedgerEntryAddOption,
  ledgerEntryForm,
  ledgerEntryVersion,
} from "#templates/admin/ledger/entry-form.ts";
import { humanDescription } from "#templates/admin/ledger/formatting.tsx";
import {
  accountCellFor,
  accountLabelText,
  type LedgerNames,
} from "#templates/admin/ledger.tsx";
import { ActionButton, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { ConfirmForm } from "#templates/components/admin-save-forms.tsx";
import { SelectField } from "#templates/components/select-field.tsx";
import type { AdminSession } from "#types";

type LedgerEntryFormValues = {
  amount: string;
  occurredAt: string;
  entryType?: string;
};

type LedgerEntryPageData = {
  error?: string | undefined;
  names: LedgerNames;
  returnUrl: string;
  session: AdminSession;
  values: LedgerEntryFormValues;
};

const LedgerEntryCancel = ({
  returnUrl,
}: {
  returnUrl: string;
}): JSX.Element => (
  <p>
    <ActionButton href={returnUrl} variant="secondary">
      {t("common.cancel")}
    </ActionButton>
  </p>
);

const ledgerEntryPage = (
  headingKey: string,
  session: AdminSession,
  error: string | undefined,
  child: Child,
): string =>
  renderAdminPageSpec({
    body: (
      <>
        <h1>{t(headingKey)}</h1>
        {child}
      </>
    ),
    flash: { error },
    route: "ledger",
    session,
    title: t(headingKey),
  });

const LedgerEntryForm = ({
  action,
  afterFields,
  buttonText,
  children,
  extraFields,
  fieldsHtml,
  icon,
  legend,
  returnUrl,
}: {
  action: string;
  afterFields?: Child;
  buttonText: string;
  children?: Child;
  extraFields?: Child;
  fieldsHtml: string;
  icon: "plus" | "save";
  legend: string;
  returnUrl: string;
}): JSX.Element => (
  <AdminPostForm action={action} legend={legend}>
    {children}
    {hiddenInputs([["returnUrl", returnUrl]])}
    <Raw html={fieldsHtml} />
    {extraFields}
    <SubmitButton icon={icon}>{buttonText}</SubmitButton>
    {afterFields}
  </AdminPostForm>
);

/** The choice of the booking order whose tax a new extra amount joins. It
 * shows only when the attendee has an order whose stored tax charges tax. */
const TaxOrderField = ({
  orders,
}: {
  orders: readonly TaxedOrder[];
}): JSX.Element | null =>
  orders.length === 0 ? null : (
    <label for={TAX_ORDER_FIELD}>
      {t("admin.ledger.add.tax_order")}
      <SelectField
        id={TAX_ORDER_FIELD}
        name={TAX_ORDER_FIELD}
        options={[
          { label: t("admin.ledger.add.no_tax"), value: "" },
          ...orders.map(({ openedAt, record }) => ({
            label: t("admin.ledger.add.tax_order_option", {
              date: formatDateLongLabel(openedAt),
              rate: taxRatePercent(record.state.assessment.policy),
            }),
            value: record.bookingGroup,
          })),
        ]}
        value={savedFormValue(TAX_ORDER_FIELD)}
      />
      <small>{t("admin.ledger.add.tax_order_hint")}</small>
    </label>
  );

export const adminLedgerEntryNewPage = ({
  account,
  names,
  options,
  taxOrders,
  values,
  returnUrl,
  session,
  error,
}: LedgerEntryPageData & {
  account: AccountRef;
  options: LedgerEntryAddOption[];
  taxOrders: readonly TaxedOrder[];
}): string =>
  ledgerEntryPage(
    "admin.ledger.add.heading",
    session,
    error,
    <LedgerEntryForm
      action={`/admin/ledger/${account.type}/${account.id}/add`}
      afterFields={<LedgerEntryCancel returnUrl={returnUrl} />}
      buttonText={t("admin.ledger.add.submit")}
      extraFields={<TaxOrderField orders={taxOrders} />}
      fieldsHtml={defineLedgerEntryAddForm(options).render(values)}
      icon="plus"
      legend={t("admin.ledger.add.heading")}
      returnUrl={returnUrl}
    >
      <div class="prose">
        <p>
          {t("admin.ledger.add.account")}{" "}
          <strong>{accountLabelText(account, names)}</strong>
        </p>
      </div>
    </LedgerEntryForm>,
  );

/** The draft must keep the versions that the operator saw. */
const entryVersions = (
  transfer: Transfer,
  taxRevision: number | null,
): Record<string, string> => {
  const draft = getSavedFormData();
  const entryVersion =
    draft?.getString("entryVersion") ?? ledgerEntryVersion(transfer);
  return taxRevision === null
    ? { entryVersion }
    : {
        entryVersion,
        [TAX_REVISION_FIELD]:
          draft?.getString(TAX_REVISION_FIELD) ?? String(taxRevision),
      };
};

/** The edit page of one owner-entered entry. A taxed charge carries the tax
 * revision that the page shows, so a save from an old page is refused.
 * `amount` is the amount the page shows and the delete form confirms. */
export const adminLedgerEntryEditPage = ({
  amount,
  transfer,
  names,
  values,
  returnUrl,
  session,
  error,
  taxRevision,
}: LedgerEntryPageData & {
  amount: number;
  taxRevision: number | null;
  transfer: Transfer;
}): string => {
  const versions = entryVersions(transfer, taxRevision);
  return ledgerEntryPage(
    "admin.ledger.edit.heading",
    session,
    error,
    <>
      <div class="prose">
        <p>{humanDescription(transfer, accountCellFor(names))}</p>
        {taxRevision === null ? null : (
          <p>{t("admin.ledger.taxed_charge.hint")}</p>
        )}
      </div>
      <LedgerEntryForm
        action={`/admin/ledger/entries/${transfer.id}/edit`}
        buttonText={t("common.save_changes")}
        fieldsHtml={ledgerEntryForm.render(values)}
        icon="save"
        legend={t("admin.ledger.edit.heading")}
        returnUrl={returnUrl}
      >
        {hiddenInputs(Object.entries(versions))}
      </LedgerEntryForm>
      <ConfirmForm
        action={`/admin/ledger/entries/${transfer.id}/delete`}
        buttonText={t("admin.ledger.delete.submit")}
        hiddenFields={versions}
        label={t("admin.ledger.delete.label")}
        legend={t("admin.ledger.delete.heading")}
        name={formatCurrency(amount)}
        returnUrl={returnUrl}
      >
        <p>
          {t(
            taxRevision === null
              ? "admin.ledger.delete.warning"
              : "admin.ledger.taxed_charge.delete_warning",
          )}
        </p>
        <p>
          {t("admin.ledger.delete.confirm_prompt", {
            amount: formatCurrency(amount),
          })}
        </p>
      </ConfirmForm>
      <LedgerEntryCancel returnUrl={returnUrl} />
    </>,
  );
};

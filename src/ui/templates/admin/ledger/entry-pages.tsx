import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { TAX_REVISION_FIELD } from "#routes/admin/ledger/taxed-charges.ts";
import { formatCurrency } from "#shared/currency.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type { AccountRef, Transfer } from "#shared/ledger/types.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  defineLedgerEntryAddForm,
  type LedgerEntryAddOption,
  ledgerEntryForm,
} from "#templates/admin/ledger/entry-form.ts";
import { humanDescription } from "#templates/admin/ledger/formatting.tsx";
import {
  accountCellFor,
  accountLabelText,
  type LedgerNames,
} from "#templates/admin/ledger.tsx";
import { ActionButton, SubmitButton } from "#templates/components/actions.tsx";
import { ConfirmForm } from "#templates/components/save-form.tsx";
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
    body: child,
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
  fieldsHtml,
  icon,
  returnUrl,
}: {
  action: string;
  afterFields?: Child;
  buttonText: string;
  children?: Child;
  fieldsHtml: string;
  icon: "plus" | "save";
  returnUrl: string;
}): JSX.Element => (
  <CsrfForm action={action}>
    {children}
    {hiddenInputs([["returnUrl", returnUrl]])}
    <Raw html={fieldsHtml} />
    <SubmitButton icon={icon}>{buttonText}</SubmitButton>
    {afterFields}
  </CsrfForm>
);

export const adminLedgerEntryNewPage = ({
  account,
  names,
  options,
  values,
  returnUrl,
  session,
  error,
}: LedgerEntryPageData & {
  account: AccountRef;
  options: LedgerEntryAddOption[];
}): string =>
  ledgerEntryPage(
    "admin.ledger.add.heading",
    session,
    error,
    <LedgerEntryForm
      action={`/admin/ledger/${account.type}/${account.id}/add`}
      afterFields={<LedgerEntryCancel returnUrl={returnUrl} />}
      buttonText={t("admin.ledger.add.submit")}
      fieldsHtml={defineLedgerEntryAddForm(options).render(values)}
      icon="plus"
      returnUrl={returnUrl}
    >
      <div class="prose">
        <h1>{t("admin.ledger.add.heading")}</h1>
        <p>
          {t("admin.ledger.add.account")}{" "}
          <strong>{accountLabelText(account, names)}</strong>
        </p>
      </div>
    </LedgerEntryForm>,
  );

/** The hidden tax revision of a taxed charge's forms, and nothing for any
 * other entry. */
const taxRevisionInput = (taxRevision: number | null): Child =>
  taxRevision === null
    ? null
    : hiddenInputs([[TAX_REVISION_FIELD, String(taxRevision)]]);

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
}): string =>
  ledgerEntryPage(
    "admin.ledger.edit.heading",
    session,
    error,
    <>
      <div class="prose">
        <h1>{t("admin.ledger.edit.heading")}</h1>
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
        returnUrl={returnUrl}
      >
        {taxRevisionInput(taxRevision)}
      </LedgerEntryForm>
      <ConfirmForm
        action={`/admin/ledger/entries/${transfer.id}/delete`}
        buttonText={t("admin.ledger.delete.submit")}
        label={t("admin.ledger.delete.label")}
        name={formatCurrency(amount)}
        returnUrl={returnUrl}
      >
        {taxRevisionInput(taxRevision)}
        <h2>{t("admin.ledger.delete.heading")}</h2>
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

import type { ModifierRow } from "#db/modifiers.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatCurrency } from "#shared/currency.ts";
import { modifierRecord } from "#shared/records/modifiers.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { editPanel } from "#templates/admin/admin-page.tsx";
import { RunningTotalsSection } from "#templates/admin/aggregate-owners.tsx";
import { entityDeletePage } from "#templates/admin/confirm-page.tsx";
import {
  type AccountLedgerData,
  EmbeddedAccountStatementSection,
} from "#templates/admin/ledger/statement.tsx";
import { MoneyAdjustSection } from "#templates/admin/money-adjust-section.tsx";
import {
  catalogParagraph,
  defineRecordPages,
  editNameColumn,
} from "#templates/admin/resource-pages.tsx";
import { saveFormComponent } from "#templates/components/save-form.tsx";
import { getModifierForm } from "#templates/fields/modifier.ts";
import type { Modifier } from "#types";
import {
  type AnswerLinks,
  AnswerLinksForm,
  type ScopeLinks,
  ScopeLinksForm,
} from "./links.tsx";
import {
  modifierAggregateToFieldValues,
  modifierToFieldValues,
  ruleSummary,
} from "./values.ts";

const renderModifierFormFields = (
  modifier?: Modifier,
  values?: Record<string, string | number | null>,
): string => {
  const form = getModifierForm();
  return form.render(values ?? modifierToFieldValues(modifier, form.fields));
};

const ModifierRevenueAdjustSection = ({
  modifier,
}: {
  modifier: Modifier;
}): JSX.Element => (
  <MoneyAdjustSection
    action={`/admin/modifiers/${modifier.id}/revenue`}
    currentLabel={t("modifiers.adjust_revenue_current")}
    currentValue={modifier.totalRevenue}
    inputId="total_revenue"
    inputLabel={t("modifiers.adjust_revenue_new_label")}
    inputName="totalRevenue"
    submitLabel={t("modifiers.adjust_revenue_submit")}
    title={t("modifiers.adjust_revenue")}
    warning={t("modifiers.adjust_revenue_warning")}
  />
);

const ModifierLedgerSection = ({
  ledger,
}: {
  ledger: AccountLedgerData;
}): JSX.Element =>
  EmbeddedAccountStatementSection({
    fullLedgerHref: `/admin/ledger/${ledger.account.type}/${ledger.account.id}`,
    ledger,
    returnUrl: `/admin/modifiers/${ledger.account.id}/edit`,
  });

type ModifierRenderValues = Record<string, string | number | null>;

interface ModifierValuesProps {
  modifier: Modifier;
  values?: ModifierRenderValues;
}

const submittedValues = (
  values: ModifierRenderValues | undefined,
): { values: ModifierRenderValues } | object => (values ? { values } : {});

const ModifierFieldsForm = saveFormComponent<
  ModifierValuesProps & {
    action: string;
  }
>(({ modifier, values }) => ({
  children: (
    <>
      <Raw html={renderModifierFormFields(modifier, values)} />
      <RunningTotalsSection
        owner="modifier"
        record={modifier}
        values={values ?? modifierAggregateToFieldValues(modifier)}
      />
    </>
  ),
  submitLabel: t("common.save_changes"),
}));

const modifierColumns: readonly TableColumn<Modifier>[] = [
  // Every role that reaches the list can open the edit page.
  editNameColumn("modifierEdit"),
  {
    cell: ruleSummary,
    header: () => t("modifiers.rule_column"),
    key: "rule",
  },
  {
    cell: (modifier) => modifier.totalUses,
    class: "quantity",
    header: () => t("modifiers.uses_column"),
    key: "uses",
  },
  {
    cell: (modifier) => modifier.usageCount,
    class: "quantity",
    header: () => t("modifiers.orders_column"),
    key: "orders",
  },
  {
    cell: (modifier) => formatCurrency(modifier.totalRevenue),
    class: "amount",
    header: () => t("modifiers.revenue_column"),
    key: "revenue",
  },
];

/** The modifiers list and create pages. The section sub-nav holds the Add
 *  link, so the list has no Add button. */
export const modifierPages = defineRecordPages(modifierRecord, {
  list: {
    columns: modifierColumns,
    empty: catalogParagraph("modifiers.no_modifiers"),
    guide: "modifiers",
  },
  renderFields: () => <Raw html={renderModifierFormFields()} />,
  resource: "modifiers",
});

export const ModifierEditPanel = ({
  answerLinks,
  error,
  ledger,
  links,
  modifier,
  values,
}: ModifierValuesProps & {
  answerLinks: AnswerLinks | null;
  error?: string;
  ledger?: AccountLedgerData;
  links: ScopeLinks | null;
}): JSX.Element =>
  editPanel(error)(
    <>
      <ModifierFieldsForm
        action={`/admin/modifiers/${modifier.id}/edit`}
        modifier={modifier}
        {...submittedValues(values)}
      />
      <ModifierRevenueAdjustSection modifier={modifier} />
      {ledger && <ModifierLedgerSection ledger={ledger} />}
      {links && <ScopeLinksForm links={links} modifier={modifier} />}
      {answerLinks && (
        <AnswerLinksForm answerLinks={answerLinks} modifier={modifier} />
      )}
    </>,
  );

export const adminModifierDeletePage = entityDeletePage(
  (modifier: ModifierRow) => ({
    action: `/admin/modifiers/${modifier.id}/delete`,
    active: { section: "/admin/modifiers" },
    buttonText: t("modifiers.delete.submit"),
    children: (
      <>
        <h1>{t("modifiers.delete.heading")}</h1>
        <p>{t("modifiers.delete.confirm", { name: modifier.name })}</p>
        <p>{t("modifiers.delete.confirm_prompt")}</p>
      </>
    ),
    danger: false,
    label: t("modifiers.name_label"),
    name: modifier.name,
    title: t("modifiers.delete.heading"),
  }),
);

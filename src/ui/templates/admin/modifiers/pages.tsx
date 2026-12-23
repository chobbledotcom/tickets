import type { ModifierRow } from "#db/modifiers.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { formatCurrency } from "#shared/currency.ts";
import { modifierTriggerNeedsQuestions } from "#shared/price-modifier.ts";
import { modifierRecord } from "#shared/records/modifiers.ts";
import { firstOf } from "#shared/required-value.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { editPanel } from "#templates/admin/admin-page.tsx";
import { RunningTotalsSection } from "#templates/admin/aggregate-owners.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  type AccountLedgerData,
  EmbeddedAccountStatementSection,
} from "#templates/admin/ledger/statement.tsx";
import { MoneyAdjustSection } from "#templates/admin/money-adjust-section.tsx";
import {
  catalogParagraph,
  defineRecordPages,
  editNameColumn,
  groupedRecordFields,
} from "#templates/admin/resource-pages.tsx";
import { adminSaveFormComponent } from "#templates/components/admin-form.tsx";
import { getModifierForm } from "#templates/fields/modifier.ts";
import type { AdminLevel, Modifier } from "#types";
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

/* jscpd:ignore-start -- static data, not code */
const MODIFIER_SECTIONS = {
  active: "modifiers.form.status",
  calcKind: "modifiers.rule_column",
  calcValue: "modifiers.rule_column",
  code: "modifiers.form.scope",
  direction: "modifiers.rule_column",
  maxPerOrder: "modifiers.stock.label",
  minSubtotal: "modifiers.form.scope",
  minVisits: "modifiers.form.scope",
  name: "modifiers.rule_column",
  scope: "modifiers.form.scope",
  stock: "modifiers.stock.label",
  trigger: "modifiers.form.scope",
} as const;
/* jscpd:ignore-end */

const fieldsWithoutAnswerTrigger = (
  fields: ReturnType<typeof getModifierForm>["fields"],
) =>
  fields
    .filter((field) => field.name !== "maxPerOrder")
    .map((field) =>
      field.name !== "trigger"
        ? field
        : {
            ...field,
            hint: t("modifiers.form.trigger_hint_no_questions"),
            options: firstOf(
              field.options.filter(
                ({ value }) => !modifierTriggerNeedsQuestions(value),
              ),
              "A modifier needs a trigger choice",
            ),
          },
    );

const renderModifierFormFields = (
  modifier?: Modifier,
  values?: Record<string, string | number | null>,
): JSX.Element => {
  const { fields } = getModifierForm();
  const showAnswers =
    settingsRead.features.questions ||
    !modifierTriggerNeedsQuestions("answer", modifier?.trigger);
  const draft = values ?? modifierToFieldValues(modifier, fields);
  const renderedValues =
    modifier !== undefined &&
    !showAnswers &&
    modifierTriggerNeedsQuestions(draft.trigger)
      ? { ...draft, trigger: modifier.trigger }
      : draft;
  return groupedRecordFields(
    showAnswers ? fields : fieldsWithoutAnswerTrigger(fields),
    ({ name }) => MODIFIER_SECTIONS[name],
    renderedValues,
  );
};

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

const ModifierFieldsForm = adminSaveFormComponent<
  ModifierValuesProps & {
    action: string;
  }
>(({ modifier, values }) => ({
  children: (
    <>
      {renderModifierFormFields(modifier, values)}
      <RunningTotalsSection
        owner="modifier"
        record={modifier}
        values={values ?? modifierAggregateToFieldValues(modifier)}
      />
    </>
  ),
  layout: "sections",
  submitLabel: t("common.save_changes"),
}));

/* jscpd:ignore-start -- declarative modifier table columns, not code */
const modifierColumns: readonly TableColumn<Modifier>[] = [
  // Every role that reaches the list can open the edit page.
  editNameColumn("modifierEdit"),
  {
    cell: ruleSummary,
    header: () => t("modifiers.rule_column"),
  },
  {
    cell: (modifier) => modifier.totalUses,
    class: "quantity",
    header: () => t("modifiers.uses_column"),
  },
  {
    cell: (modifier) => modifier.usageCount,
    class: "quantity",
    header: () => t("modifiers.orders_column"),
  },
  {
    cell: (modifier) => formatCurrency(modifier.totalRevenue),
    class: "amount",
    header: () => t("modifiers.revenue_column"),
  },
];
/* jscpd:ignore-end */

/** The modifiers list and create pages. The section sub-nav holds the Add
 *  link, so the list has no Add button. */
export const modifierPages = defineRecordPages(modifierRecord, {
  fieldLayout: "sections",
  list: {
    columns: modifierColumns,
    empty: catalogParagraph("modifiers.no_modifiers"),
    guide: true,
  },
  renderFields: () => renderModifierFormFields(),
});

export const ModifierEditPanel = ({
  adminLevel,
  answerLinks,
  error,
  ledger,
  links,
  modifier,
  values,
}: ModifierValuesProps & {
  adminLevel: AdminLevel;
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
      <MoneyAdjustSection
        adminLevel={adminLevel}
        currentValue={modifier.totalRevenue}
        destination="modifierRevenue"
        id={modifier.id}
      />
      {ledger && <ModifierLedgerSection ledger={ledger} />}
      {links && <ScopeLinksForm links={links} modifier={modifier} />}
      {answerLinks && (
        <AnswerLinksForm answerLinks={answerLinks} modifier={modifier} />
      )}
    </>,
  );

export const adminModifierDeletePage = recordDeletePage<ModifierRow>(
  "modifierDelete",
  {
    name: recordName,
  },
);

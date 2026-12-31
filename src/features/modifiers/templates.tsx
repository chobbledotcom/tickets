import { settingsRead } from "#db/settings/read.ts";
import {
  type AccountLedgerData,
  EmbeddedAccountStatementSection,
} from "#features/ledger/statement.tsx";
import { t } from "#i18n";
import { formatCurrency } from "#shared/currency/index.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { editPanel } from "#templates/admin/admin-page.tsx";
import { RunningTotalsSection } from "#templates/admin/aggregate-owners.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import { MoneyAdjustSection } from "#templates/admin/money-adjust-section.tsx";
import {
  catalogParagraph,
  defineRecordPages,
  editNameColumn,
  groupedRecordFields,
} from "#templates/admin/resource-pages.tsx";
import { adminSaveFormComponent } from "#templates/components/admin-form.tsx";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";
import { fieldsToBoxes } from "#templates/fields/record-fields.ts";
import type { Modifier } from "#types";
import {
  type AnswerLinks,
  AnswerLinksForm,
  type ScopeLinks,
  ScopeLinksForm,
} from "./admin-links.tsx";
import {
  modifierAggregateToFieldValues,
  modifierToFieldValues,
  ruleSummary,
} from "./admin-values.ts";
import type { ModifierRow } from "./db.ts";
import { MODIFIER_FIELDS } from "./fields.ts";
import { modifierTriggerNeedsQuestions } from "./price.ts";
import { modifierRecord } from "./record.ts";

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

const renderModifierFormFields = (
  modifier?: Modifier,
  values?: Record<string, string | number | null>,
): JSX.Element => {
  const features = settingsRead.features;
  const boxes = fieldsToBoxes(MODIFIER_FIELDS, undefined, {
    features,
    ...(modifier === undefined
      ? {}
      : { values: { trigger: modifier.trigger } }),
  });
  const showAnswers =
    features.questions ||
    !modifierTriggerNeedsQuestions("answer", modifier?.trigger);
  const draft = values ?? modifierToFieldValues(modifier, boxes);
  const renderedValues =
    modifier !== undefined &&
    !showAnswers &&
    modifierTriggerNeedsQuestions(draft.trigger)
      ? { ...draft, trigger: modifier.trigger }
      : draft;
  const fields = showAnswers
    ? boxes
    : boxes
        .filter((field) => field.name !== "maxPerOrder")
        .map((field) =>
          field.name === "trigger"
            ? { ...field, hint: t("modifiers.form.trigger_hint_no_questions") }
            : field,
        );
  return groupedRecordFields(
    fields,
    ({ name }) => MODIFIER_SECTIONS[name],
    renderedValues,
  );
};

const ModifierLedgerSection = ({
  ledger,
  surface,
}: {
  ledger: AccountLedgerData;
  surface: SurfaceViewer;
}): JSX.Element =>
  EmbeddedAccountStatementSection({
    fullLedgerHref: `/admin/ledger/${ledger.account.type}/${ledger.account.id}`,
    ledger,
    returnUrl: `/admin/modifiers/${ledger.account.id}/edit`,
    surface,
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
  answerLinks,
  error,
  ledger,
  links,
  modifier,
  surface,
  values,
}: ModifierValuesProps & {
  answerLinks: AnswerLinks | null;
  error?: string;
  ledger?: AccountLedgerData;
  links: ScopeLinks | null;
  surface: SurfaceViewer;
}): JSX.Element =>
  editPanel(error)(
    <>
      <ModifierFieldsForm
        action={`/admin/modifiers/${modifier.id}/edit`}
        modifier={modifier}
        {...submittedValues(values)}
      />
      <MoneyAdjustSection
        currentValue={modifier.totalRevenue}
        destination="modifierRevenue"
        id={modifier.id}
        surface={surface}
      />
      {ledger && <ModifierLedgerSection ledger={ledger} surface={surface} />}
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

import * as v from "valibot";
import type { ModifierRow } from "#db/modifiers.ts";
import { t } from "#i18n";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { formatCurrency } from "#shared/currency.ts";
import { modifierRecord } from "#shared/records/modifiers.ts";
import { siteFeatures } from "#shared/site-features.ts";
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
import { picklistOptions } from "#templates/fields/picklist-options.ts";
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

const baseTriggerOptions = () =>
  picklistOptions(v.picklist(["automatic", "code", "optional"]), (value) =>
    t(`modifiers.trigger.${value}`),
  );

const renderModifierFormFields = (
  modifier?: Modifier,
  values?: Record<string, string | number | null>,
): JSX.Element => {
  const form = getModifierForm();
  const fields = siteFeatures().questions
    ? form.fields
    : form.fields
        .filter((field) => field.name !== "maxPerOrder")
        .map((field) =>
          field.name === "trigger"
            ? {
                ...field,
                hint: t("modifiers.form.trigger_hint_no_questions"),
                options: baseTriggerOptions(),
              }
            : field,
        );
  return groupedRecordFields(
    fields,
    ({ name }) => MODIFIER_SECTIONS[name],
    values ?? modifierToFieldValues(modifier, form.fields),
  );
};

const ModifierRevenueAdjustSection = ({
  modifier,
  surface,
}: {
  modifier: Modifier;
  surface: AdminSurfaceContext;
}): JSX.Element => (
  <MoneyAdjustSection
    action={`/admin/modifiers/${modifier.id}/revenue`}
    canAdjust={adminDestinationAllowed("modifierRevenue", surface)}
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
  surface: AdminSurfaceContext;
}): JSX.Element =>
  editPanel(error)(
    <>
      <ModifierFieldsForm
        action={`/admin/modifiers/${modifier.id}/edit`}
        modifier={modifier}
        {...submittedValues(values)}
      />
      <ModifierRevenueAdjustSection modifier={modifier} surface={surface} />
      {ledger && (
        <EmbeddedAccountStatementSection
          ledger={ledger}
          returnUrl={`/admin/modifiers/${modifier.id}/edit`}
          surface={surface}
        />
      )}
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

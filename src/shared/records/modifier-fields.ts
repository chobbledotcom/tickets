// effects: pure
/** The modifier fields. The form derives from this one list, so the box order
 *  and the form values cannot drift from the record's write input. */

import { t } from "#i18n";
import {
  CalcKindSchema,
  ModifierDirectionSchema,
  ModifierScopeSchema,
  ModifierTriggerSchema,
} from "#shared/price-modifier.ts";
import type { FormField } from "#shared/rest/field-specs.ts";
import { parseOptionalMinorUnits } from "#shared/validation/money.ts";
import { parseSignedInt } from "#shared/validation/number.ts";
import {
  keyedLabel,
  picklistOptions,
} from "#templates/fields/picklist-options.ts";
import { validateWholeNumber } from "#templates/fields/validators.ts";

const DECIMAL_VALUE_PATTERN = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

const isDecimalValue = (value: string): boolean => {
  const trimmed = value.trim();
  return (
    DECIMAL_VALUE_PATTERN.test(trimmed) && Number.isFinite(Number(trimmed))
  );
};

/* jscpd:ignore-start -- a list of field records, not code */
export const MODIFIER_FIELDS = [
  {
    key: "name",
    kind: "text",
    label: "modifiers.form.name",
    placeholder: "modifiers.form.name_placeholder",
    required: true,
  },
  {
    choices: picklistOptions(CalcKindSchema, keyedLabel("modifiers.calc_kind")),
    default: "fixed",
    invalidMessageKey: "modifiers.form.invalid_type",
    key: "calcKind",
    kind: "select",
    label: "modifiers.form.type",
  },
  {
    choices: picklistOptions(
      ModifierDirectionSchema,
      keyedLabel("modifiers.direction"),
    ),
    default: "charge",
    invalidMessageKey: "modifiers.form.invalid_direction",
    key: "direction",
    kind: "select",
    label: "modifiers.form.direction",
  },
  {
    hint: "modifiers.form.value_hint",
    key: "calcValue",
    kind: "price",
    label: "modifiers.form.value",
    parse: (value: string) => Number(value),
    required: true,
    validate: (value: string) =>
      isDecimalValue(value) ? null : t("modifiers.error.invalid_number"),
  },
  {
    choices: picklistOptions(
      ModifierTriggerSchema,
      keyedLabel("modifiers.trigger"),
    ).map((choice) =>
      choice.value === "answer"
        ? { ...choice, feature: "questions" as const }
        : choice,
    ),
    default: "automatic",
    hint: "modifiers.form.trigger_hint",
    invalidMessageKey: "modifiers.form.invalid_trigger",
    key: "trigger",
    kind: "select",
    label: "modifiers.form.trigger",
  },
  {
    hint: "modifiers.form.code_hint",
    key: "code",
    kind: "text",
    label: "modifiers.form.code",
    placeholder: "modifiers.form.code_placeholder",
    required: false,
  },
  {
    choices: picklistOptions(
      ModifierScopeSchema,
      keyedLabel("modifiers.scope"),
    ),
    default: "all",
    hint: "modifiers.form.scope_hint",
    invalidMessageKey: "modifiers.form.invalid_scope",
    key: "scope",
    kind: "select",
    label: "modifiers.form.scope",
  },
  {
    hint: "modifiers.form.min_subtotal_hint",
    key: "minSubtotal",
    kind: "price",
    label: "modifiers.min_subtotal.label",
    parse: (value: string) => (value ? Number.parseFloat(value) : 0),
    required: false,
    validate: (value: string) =>
      parseOptionalMinorUnits(value) === null
        ? t("modifiers.form.invalid_min_subtotal")
        : null,
  },
  {
    hint: "modifiers.form.min_visits_hint",
    key: "minVisits",
    kind: "count",
    label: "modifiers.min_visits.label",
    min: 0,
    parse: (value: string) => parseSignedInt(value) ?? 0,
    required: false,
    validate: validateWholeNumber(t("modifiers.min_visits.label")),
  },
  {
    hint: "modifiers.form.stock_hint",
    key: "stock",
    kind: "count",
    label: "modifiers.stock.label",
    min: 0,
    required: false,
  },
  {
    hint: "modifiers.max_per_order.hint",
    key: "maxPerOrder",
    kind: "count",
    label: "modifiers.max_per_order.label",
    min: 1,
    required: false,
  },
  {
    key: "active",
    kind: "switch",
    label: "modifiers.form.active",
    legendLabel: "modifiers.form.status",
    optionLabel: "modifiers.form.active",
  },
] as const satisfies readonly FormField[];
/* jscpd:ignore-end */

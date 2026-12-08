// effects: pure
/**
 * Pure value builders for the modifier pages: the human-readable rule summary
 * and the form-field value maps. No JSX — data in, data out.
 */

import { t } from "#i18n";
import { toMajorUnits } from "#shared/currency.ts";
import type { Field } from "#shared/forms/field.ts";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { getModifierForm } from "#templates/fields/modifier.ts";
import type { Modifier } from "#types";

/** Human-readable summary of a modifier's rule, for example "Discount · 10%". */
export const ruleSummary = (m: Modifier): string => {
  const value = String(m.calcValue);
  if (m.calcKind === "multiply") {
    return t("modifiers.rule.multiply", { value });
  }
  const action = t(
    m.direction === "discount"
      ? "modifiers.action.discount"
      : "modifiers.action.charge",
  );
  return t(
    m.calcKind === "percent"
      ? "modifiers.rule.percent"
      : "modifiers.rule.fixed",
    { action, value },
  );
};

/** Pre-fill form values from a modifier. New modifiers default to active.
 * Callers can pass built `fields` so one render does not rebuild them and
 * re-run picklist i18n twice. Defaults to a fresh build for standalone calls. */
export const modifierToFieldValues = (
  modifier?: Modifier,
  fields: readonly Field[] = getModifierForm().fields,
): Record<string, string | number | null> =>
  entityToFieldValues(
    modifier,
    fields,
    {
      maxPerOrder: (m) => m.maxPerOrder ?? "",
      minSubtotal: (m) =>
        m.minSubtotal ? Number(toMajorUnits(m.minSubtotal)) : "",
      minVisits: (m) => m.minVisits || "",
      stock: (m) => m.stock ?? "",
    },
    modifier ? undefined : { active: "1" },
  );

export const modifierAggregateToFieldValues = (
  modifier: Modifier,
): Record<string, string | number> => ({
  totalUses: modifier.totalUses,
  usageCount: modifier.usageCount,
});

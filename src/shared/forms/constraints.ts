// effects: pure
import { isMaskSentinel } from "#db/settings/mask.ts";
import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import { effectiveMaxLength, type Field } from "#shared/forms/field.ts";
import { stripSensitiveSavedFields } from "#shared/forms/saved-data.ts";
import { readSubmittedText } from "#shared/forms/submitted-value.ts";
import { maxLengthError } from "#shared/forms/text-cap.ts";

/** The refusal for a value the declared field type turns down. */
export const invalidFieldMessage = (field: Field): string =>
  field.invalidMessage ?? t("error.field_invalid", { label: field.label });

export const numberError = (field: Field, value: number): string | null => {
  if (!Number.isFinite(value)) return invalidFieldMessage(field);
  if (field.min !== undefined && value < field.min) {
    return t("fields.validation.min_value", {
      label: field.label,
      min: field.min,
    });
  }
  if (field.max !== undefined && value > field.max) {
    return t("fields.validation.max_value", {
      label: field.label,
      max: field.max,
    });
  }
  return null;
};

/** Cross-field validator ensuring two named fields carry the same value. */
export const fieldsMatch =
  <TKey extends string>(first: TKey, second: TKey, messageKey: string) =>
  (values: Record<TKey, unknown>): string | null =>
    values[first] !== values[second] ? t(messageKey) : null;

/** The refusal for a value shorter than the field's declared minlength. */
export const minLengthError = (field: Field, value: string): string | null =>
  field.minlength !== undefined && value.length < field.minlength
    ? t("fields.validation.min_length", {
        label: field.label,
        min: field.minlength,
      })
    : null;

const fieldChecks =
  (check: (form: FormParams, field: Field) => string | null) =>
  (form: FormParams, fields: readonly Field[]): string | null => {
    stripSensitiveSavedFields(fields);
    for (const field of fields) {
      const error = check(form, field);
      if (error !== null) return error;
    }
    return null;
  };

const checkCap = (
  field: Field,
  max: number | undefined,
  value: string,
  masked: boolean,
): string | null =>
  masked && isMaskSentinel(value)
    ? null
    : maxLengthError(field.label, max, value);

/** Settings also mask passwords and check each number in field order. */
export const formFieldError = fieldChecks((form, field) => {
  const value = form.getString(field.name);
  const masked = field.type === "password" || field.secret === true;
  return (
    checkCap(field, effectiveMaxLength(field), value, masked) ??
    (field.type === "number" && value
      ? numberError(field, Number(value))
      : null)
  );
});

/** A custom rule runs before the length check on its own box. */
export const formCapError = fieldChecks((form, field) => {
  if (field.validate || field.visible === false) return null;
  const max = effectiveMaxLength(field);
  if (max === undefined) return null;
  return checkCap(
    field,
    max,
    readSubmittedText(form, field),
    field.secret === true,
  );
});

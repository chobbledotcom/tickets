import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import {
  invalidFieldMessage,
  outOfRangeError,
} from "#shared/forms/constraints.ts";
import {
  type ChoiceField,
  effectiveMaxLength,
  type Field,
} from "#shared/forms/field.ts";
import {
  DATETIME_PARTIAL_ERROR,
  readSubmittedFieldValue,
} from "#shared/forms/submitted-value.ts";
import type { FieldValues } from "#shared/forms/values.ts";

export type ValidationResult<T = FieldValues> =
  | { valid: true; values: T }
  | { valid: false; error: string };

type FieldValidationResult =
  | { valid: true; value: string | number | null }
  | { valid: false; error: string };

const parseFieldValue = (
  field: Field,
  trimmed: string,
): string | number | null =>
  field.parse
    ? field.parse(trimmed)
    : field.type === "select" && !trimmed
      ? null
      : field.type === "number"
        ? trimmed
          ? Number(trimmed)
          : null
        : trimmed;

const hasInvalidChoice = (
  field: ChoiceField<"select">,
  value: string,
): boolean => !field.options.some((option) => option.value === value);

const requiredFieldError = (field: Field): FieldValidationResult => ({
  error: field.requiredMessage ?? `${field.label} is required`,
  valid: false,
});

const invalidFieldError = (field: Field): FieldValidationResult => ({
  error: invalidFieldMessage(field),
  valid: false,
});

const isUnusableParsedValue = (value: string | number | null): boolean =>
  value === null || (typeof value === "number" && !Number.isFinite(value));

const collectFieldValue = (
  form: FormParams,
  field: Field,
): string | FieldValidationResult => {
  if (field.type === "checkbox-group") {
    const selection = form.getRepeatedPicklist(
      field.name,
      field.options.map((option) => option.value),
    );
    if (!selection.ok) {
      const error = field.validate?.(selection.error);
      return error ? { error, valid: false } : invalidFieldError(field);
    }
    return selection.value.join(",");
  }
  const raw = readSubmittedFieldValue(form, field);
  if (raw === null) return { error: DATETIME_PARTIAL_ERROR, valid: false };
  return raw;
};

const validateFieldText = (field: Field, value: string): string | null => {
  if (field.validate && value) {
    const error = field.validate(value);
    if (error) return error;
  }
  if (value && field.type === "select" && hasInvalidChoice(field, value)) {
    return invalidFieldMessage(field);
  }
  return tooLongErrorOrNull(field, value);
};

/** The box's refusal of a value past its cap. Null means the value fits. A
 *  JSON route that writes the same field answers with it too, so both doors
 *  use the same words. */
export const tooLongErrorOrNull = (
  field: Field,
  value: string,
): string | null => {
  const maxlength = effectiveMaxLength(field);
  if (maxlength === undefined || value.length <= maxlength) return null;
  return t("fields.validation.max_length", {
    label: field.label,
    max: maxlength,
  });
};

const validateSingleField = (
  form: FormParams,
  field: Field,
): FieldValidationResult => {
  if (field.type === "file") return { valid: true, value: null };

  const collected = collectFieldValue(form, field);
  if (typeof collected !== "string") return collected;

  const trimmed = collected;
  if (field.required && !trimmed) return requiredFieldError(field);

  const textError = validateFieldText(field, trimmed);
  if (textError !== null) return { error: textError, valid: false };

  const value = parseFieldValue(field, trimmed);
  if (trimmed && isUnusableParsedValue(value)) {
    return invalidFieldError(field);
  }
  if (typeof value === "number") {
    const rangeError = outOfRangeError(field, value);
    if (rangeError !== null) return { error: rangeError, valid: false };
  }
  return { valid: true, value };
};

export const validateForm = <T = FieldValues>(
  form: FormParams,
  fields: readonly Field[],
): ValidationResult<T> => {
  const values: FieldValues = {};
  for (const field of fields) {
    // A box the page does not draw holds no value to check. Its key stays out
    // of the values, and the read that builds the input drops it too.
    if (field.visible === false) continue;
    const result = validateSingleField(form, field);
    if (!result.valid) return result;
    values[field.name] = result.value;
  }
  return { valid: true, values: values as T };
};

/** The form's parsed values, after its schema and any cross-field rule, or the
 *  first refusal. */
export const checkedValues = <Values>(
  validation: ValidationResult<Values>,
  validateValues?: (values: Values) => string | null,
): { ok: true; value: Values } | { error: string; ok: false } => {
  if (!validation.valid) return { error: validation.error, ok: false };
  const valuesError = validateValues?.(validation.values);
  return valuesError === null || valuesError === undefined
    ? { ok: true, value: validation.values }
    : { error: valuesError, ok: false };
};

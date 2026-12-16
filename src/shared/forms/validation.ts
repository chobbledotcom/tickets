// effects: pure
import { isMaskSentinel } from "#db/settings/mask.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  invalidFieldMessage,
  outOfRangeError,
} from "#shared/forms/constraints.ts";
import {
  type ChoiceField,
  cappedBoxText,
  type Field,
} from "#shared/forms/field.ts";
import {
  processSecretField,
  type SecretFieldResult,
} from "#shared/forms/secret.ts";
import {
  DATETIME_PARTIAL_ERROR,
  readSubmittedFieldValue,
  readSubmittedText,
} from "#shared/forms/submitted-value.ts";
import { type CappedText, tooLongErrorOrNull } from "#shared/forms/text-cap.ts";
import type { FieldValues } from "#shared/forms/values.ts";
import { collectItems, stateCell } from "#shared/fp-cells.ts";

export type ValidationResult<T = FieldValues> =
  | { valid: true; values: T }
  | { valid: false; error: string };

type ValidatedFieldValue = string | number | boolean | SecretFieldResult | null;

type FieldValidationResult =
  | { valid: true; value: ValidatedFieldValue }
  | { valid: false; error: string };

const isStrictChoiceField = (
  field: Field,
): field is ChoiceField<"select" | "radio"> =>
  field.type === "radio" || (field.type === "select" && !field.allowUnknown);

const parseFieldValue = (
  field: Field,
  trimmed: string,
): string | number | null =>
  field.parse
    ? field.parse(trimmed)
    : isStrictChoiceField(field) && !trimmed
      ? null
      : field.type === "number"
        ? trimmed
          ? Number(trimmed)
          : null
        : trimmed;

const hasInvalidChoice = (
  field: ChoiceField<"select" | "radio">,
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

const cappedTextFor = (
  form: FormParams,
  field: Field,
): readonly CappedText[] => {
  if (field.validate !== undefined) return [];
  const text = readSubmittedText(form, field);
  return field.secret && isMaskSentinel(text) ? [] : cappedBoxText(field, text);
};

const validateFieldText = (field: Field, value: string): string | null => {
  if (field.validate && value) {
    const error = field.validate(value);
    if (error) return error;
  }
  if (value && isStrictChoiceField(field) && hasInvalidChoice(field, value)) {
    return invalidFieldMessage(field);
  }
  return tooLongErrorOrNull(cappedBoxText(field, value));
};

const directFieldResult = (
  form: FormParams,
  field: Field,
): FieldValidationResult | null => {
  if (field.type === "file") return { valid: true, value: null };
  if (field.type === "checkbox") {
    return {
      valid: true,
      value: form.get(field.name) === "true",
    };
  }
  if (field.secret) {
    return { valid: true, value: processSecretField(form, field.name) };
  }
  return null;
};

const validateSingleField = (
  form: FormParams,
  field: Field,
): FieldValidationResult => {
  const direct = directFieldResult(form, field);
  if (direct !== null) return direct;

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
  // A box the page does not draw holds no value to check. Its key stays out
  // of the values, and the read that builds the input drops it too.
  const visible = fields.filter((field) => field.visible !== false);
  const capError = tooLongErrorOrNull(
    visible.flatMap((field) => cappedTextFor(form, field)),
  );
  if (capError !== null) return { error: capError, valid: false };

  const failure = stateCell<{ valid: false; error: string } | null>(null);
  const entries = collectItems<readonly [string, ValidatedFieldValue]>(
    (emit) => {
      for (const field of visible) {
        const result = validateSingleField(form, field);
        if (!result.valid) {
          failure.write(result);
          return;
        }
        emit([field.name, result.value]);
      }
    },
  );
  return (
    failure.get() ?? { valid: true, values: Object.fromEntries(entries) as T }
  );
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

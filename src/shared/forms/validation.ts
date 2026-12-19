// effects: pure
import { isMaskSentinel } from "#db/settings/mask.ts";
import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import {
  invalidFieldMessage,
  minLengthError,
  outOfRangeError,
} from "#shared/forms/constraints.ts";
import {
  type ChoiceField,
  cappedBoxText,
  type Field,
} from "#shared/forms/field.ts";
import { stripSensitiveSavedFields } from "#shared/forms/saved-data.ts";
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
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import { parseEmail } from "#shared/validation/email.ts";

export type ValidationResult<T = FieldValues> =
  | { valid: true; values: T }
  | { valid: false; error: string };

type ValidatedFieldValue = string | number | boolean | SecretFieldResult | null;

const isStrictChoiceField = (
  field: Field,
): field is ChoiceField<"select" | "radio"> =>
  field.type === "radio" || (field.type === "select" && !field.parse);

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

const requiredFieldError = (field: Field): string | null =>
  field.required
    ? (field.requiredMessage ?? `${field.label} is required`)
    : null;

const invalidFieldError = (field: Field): Result<ValidatedFieldValue> =>
  errorResult(invalidFieldMessage(field));

const isUnusableParsedValue = (value: string | number | null): boolean =>
  value === null || (typeof value === "number" && !Number.isFinite(value));

const collectFieldValue = (
  form: FormParams,
  field: Field,
): string | Result<ValidatedFieldValue> => {
  if (field.type === "checkbox-group") {
    const selection = form.getRepeatedPicklist(
      field.name,
      field.options.map((option) => option.value),
    );
    if (!selection.ok) {
      const error = field.validate?.(selection.error);
      return error ? errorResult(error) : invalidFieldError(field);
    }
    return selection.value.join(",");
  }
  const raw = readSubmittedFieldValue(form, field);
  if (raw === null) return errorResult(DATETIME_PARTIAL_ERROR);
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
  if (!value) return requiredFieldError(field);
  if (field.validate) {
    const error = field.validate(value);
    if (error) return error;
  }
  if (isStrictChoiceField(field) && hasInvalidChoice(field, value)) {
    return invalidFieldMessage(field);
  }
  const short = minLengthError(field, value);
  if (short !== null) return short;
  return tooLongErrorOrNull(cappedBoxText(field, value));
};

const directFieldResult = (
  form: FormParams,
  field: Field,
): Result<ValidatedFieldValue> | null => {
  if (field.type === "file") return okResult(null);
  if (field.type === "checkbox") {
    return okResult(form.get(field.name) === "true");
  }
  if (!field.secret) return null;
  const secret = processSecretField(form, field.name);
  if (secret.action === "unchanged") return okResult(secret);
  const value = secret.action === "provided" ? secret.value : "";
  const error = validateFieldText(field, value);
  return error === null ? okResult(secret) : errorResult(error);
};

const validateSingleField = (
  form: FormParams,
  field: Field,
): Result<ValidatedFieldValue> => {
  const direct = directFieldResult(form, field);
  if (direct !== null) return direct;

  const collected = collectFieldValue(form, field);
  if (typeof collected !== "string") return collected;

  const textError = validateFieldText(field, collected);
  if (textError !== null) return errorResult(textError);
  return parseCheckedField(field, collected);
};

const parseCheckedField = (
  field: Field,
  submitted: string,
): Result<ValidatedFieldValue> => {
  const text =
    field.type === "email" && submitted ? parseEmail(submitted) : submitted;
  if (text === null) return errorResult(t("fields.validation.email"));

  const value = parseFieldValue(field, text);
  if (text && isUnusableParsedValue(value)) {
    return invalidFieldError(field);
  }
  if (typeof value === "number") {
    const rangeError = outOfRangeError(field, value);
    if (rangeError !== null) return errorResult(rangeError);
  }
  return okResult(value);
};

export const validateForm = <T = FieldValues>(
  form: FormParams,
  fields: readonly Field[],
): ValidationResult<T> => {
  stripSensitiveSavedFields(fields);
  // A box the page does not draw holds no value to check. Its key stays out
  // of the values, and the read that builds the input drops it too.
  const visible = fields.filter((field) => field.visible !== false);
  const capError = tooLongErrorOrNull(
    visible.flatMap((field) => cappedTextFor(form, field)),
  );
  if (capError !== null) return { error: capError, valid: false };

  const parsed = parseEach(
    (field: Field): Result<readonly [string, ValidatedFieldValue]> => {
      const result = validateSingleField(form, field);
      return result.ok ? okResult([field.name, result.value]) : result;
    },
  )(visible);
  return parsed.ok
    ? { valid: true, values: Object.fromEntries(parsed.value) as T }
    : { error: parsed.error, valid: false };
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

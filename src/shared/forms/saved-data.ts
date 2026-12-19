// effects: pure
import { FormParams } from "#shared/form-data.ts";
import type { Field, FieldType } from "#shared/forms/field.ts";
import { readSubmittedFieldValue } from "#shared/forms/submitted-value.ts";
import { type StateCell, stateCell } from "#shared/fp-cells.ts";
import {
  currentRequestStore,
  requestSlot,
  storeSlot,
} from "#shared/request-context.ts";

const SENSITIVE_FIELD_TYPES: ReadonlySet<FieldType> = new Set([
  "password",
  "file",
]);

export type SavedFormState = StateCell<FormParams | null>;

const SAVED_FORM_SLOT = storeSlot("savedForm", () =>
  stateCell<FormParams | null>(null),
);

const stashForm = (form: FormParams | null): void => {
  requestSlot(SAVED_FORM_SLOT)?.write(form);
};

export const setSavedFormData = (form: FormParams): void => stashForm(form);

export const clearSavedFormData = (): void => stashForm(null);

const isSensitiveField = (field: Field): boolean =>
  SENSITIVE_FIELD_TYPES.has(field.type) || Boolean(field.secret);

/** Drop declared password, file, and secret fields from the request's saved
 *  form so a follow-up error redirect never stashes them. */
export const stripSensitiveSavedFields = (fields: readonly Field[]): void => {
  const saved = getSavedFormData();
  if (!saved) return;
  if (
    !fields.some((field) => isSensitiveField(field) && saved.has(field.name))
  ) {
    return;
  }
  // Validation still needs the original values, including repeated keys.
  const searchParams = new FormParams(saved);
  for (const field of fields) {
    if (isSensitiveField(field)) searchParams.delete(field.name);
  }
  setSavedFormData(searchParams);
};

export const getSavedFormData = (): FormParams | null =>
  currentRequestStore()?.savedForm?.get() ?? null;

export const savedFormValue = (name: string): string =>
  getSavedFormData()?.getString(name) ?? "";

/** The submitted value of one field exactly as the operator sent it, or null
 * when this form never carried the field. A pre-filled field needs this
 * distinction: a submitted empty string is the buyer's choice, an absent
 * field is not. Markdown fields keep their indentation because no trimming
 * happens here. */
export const savedFormValueOrNull = (name: string): string | null => {
  const form = getSavedFormData();
  return form?.has(name) ? form.get(name) : null;
};

/** Return a restorable field value without exposing passwords, secrets, or files. */
export const getSavedFieldValue = (field: Field): string => {
  const form = getSavedFormData();
  if (!form || isSensitiveField(field)) return "";
  if (field.type === "checkbox-group") return form.getAll(field.name).join(",");
  return readSubmittedFieldValue(form, field) ?? "";
};

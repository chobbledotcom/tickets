// effects: pure
import { columnName } from "#shared/column-names.ts";
import { getFlashFormId } from "#shared/flash-context.ts";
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

const credentialName =
  /(?:^|_)(?:password|passphrase|secret|token|key)(?:_|$)/i;

const saveWithout = (form: FormParams, names: ReadonlySet<string>): void =>
  stashForm(
    names.size === 0
      ? form
      : new FormParams(
          Array.from(form.entries().filter(([name]) => !names.has(name))),
        ),
  );

export const setSavedFormData = (form: FormParams): void =>
  saveWithout(
    form,
    new Set(
      form
        .keys()
        .filter(
          (name) =>
            credentialName.test(name) || credentialName.test(columnName(name)),
        ),
    ),
  );

export const clearSavedFormData = (): void => stashForm(null);

const isSensitiveField = (field: Field): boolean =>
  SENSITIVE_FIELD_TYPES.has(field.type) || Boolean(field.secret);

/** Custom names for private fields come from the form schema. */
export const stripSensitiveSavedFields = (fields: readonly Field[]): void => {
  const saved = getSavedFormData();
  if (!saved) return;
  const names = fields.flatMap((field) =>
    isSensitiveField(field) && saved.has(field.name) ? [field.name] : [],
  );
  if (names.length > 0) saveWithout(saved, new Set(names));
};

export const getSavedFormData = (): FormParams | null =>
  currentRequestStore()?.savedForm?.get() ?? null;

export const savedFormValue = (name: string): string =>
  getSavedFormData()?.get(name) ?? "";

/** The submitted value of one field exactly as the operator sent it, or null
 * when this form never carried the field. A pre-filled field needs this
 * distinction: a submitted empty string is the buyer's choice, an absent
 * field is not. Markdown fields keep their indentation because no trimming
 * happens here. */
export const savedFormValueOrNull = (name: string): string | null => {
  const form = getSavedFormData();
  return form?.has(name) ? form.get(name) : null;
};

/** A missing checkbox on the submitted form is a deliberate choice. */
export const savedFieldValueOrNull = (
  field: Field,
  formId?: string,
): string | null => {
  const form = getSavedFormData();
  if (
    !form ||
    isSensitiveField(field) ||
    (formId && getFlashFormId() !== formId)
  )
    return null;
  if (field.type === "checkbox-group") return form.getAll(field.name).join(",");
  if (field.type === "checkbox") return form.get(field.name) ?? "";
  if (field.type === "datetime") return readSubmittedFieldValue(form, field);
  return form.get(field.name);
};

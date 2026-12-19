// effects: pure
import type { FormParams } from "#shared/form-data.ts";
import {
  type Field,
  requireCheckboxOptions,
  requireChoiceOptions,
} from "#shared/forms/field.ts";
import { renderFields } from "#shared/forms/rendering.tsx";
import type { SecretFieldResult } from "#shared/forms/secret.ts";
import {
  type ValidationResult,
  validateForm,
} from "#shared/forms/validation.ts";
import type { FieldValues } from "#shared/forms/values.ts";
import type { ValidEmail } from "#shared/validation/email.ts";

type FormFieldDefinition = Readonly<Field>;
type FormFieldDefinitions = readonly FormFieldDefinition[];

export type FormRenderValuesFor<TFields extends FormFieldDefinitions> = Partial<
  Record<TFields[number]["name"], string | number | null>
>;

type ChoiceOptionValue<F extends FormFieldDefinition> = F extends {
  type: "radio" | "select";
  options: readonly { value: infer TValue extends string }[];
}
  ? Exclude<TValue, "">
  : never;

type ScalarFieldValue<F extends FormFieldDefinition> = F["type"] extends
  | "radio"
  | "select"
  ? ChoiceOptionValue<F> | null
  : F extends { type: "email"; validate?: never }
    ? F extends { required: true }
      ? ValidEmail
      : ValidEmail | ""
    : F["type"] extends "number"
      ? number | null
      : F["type"] extends "file"
        ? null
        : string;

type ParsedFieldValue<F extends FormFieldDefinition> = F extends {
  type: "checkbox";
}
  ? boolean
  : F extends { secret: true }
    ? SecretFieldResult
    : F extends { parse: (...args: never[]) => infer T }
      ? T
      : ScalarFieldValue<F>;

type FormFieldValue<F extends FormFieldDefinition> = F extends {
  required: true;
}
  ? Exclude<ParsedFieldValue<F>, null>
  : ParsedFieldValue<F>;

/** Only a box that can disappear at request time has an optional key. */
type Visibility<F> = F extends { visible: infer V extends boolean }
  ? V
  : F extends { visible?: infer V }
    ? true | V
    : true;

export type FormValuesFor<TFields extends FormFieldDefinitions> = {
  [F in TFields[number] as Visibility<F> extends true
    ? F["name"]
    : never]: FormFieldValue<F>;
} & {
  [F in TFields[number] as boolean extends Visibility<F>
    ? F["name"]
    : never]?: FormFieldValue<F>;
};

export type FormValues<TForm> = TForm extends
  | FormDefinition<infer TFields>
  | ((...args: never[]) => FormDefinition<infer TFields>)
  ? FormValuesFor<TFields>
  : never;

type FormSectionId<TFields extends FormFieldDefinitions> =
  TFields[number] extends infer TField
    ? TField extends { section: infer TSection extends string }
      ? TSection
      : never
    : never;

export interface FormSchema<TValues> {
  fields: readonly Field[];
  validate: (form: FormParams) => ValidationResult<TValues>;
}

export type FormDefinition<TFields extends FormFieldDefinitions> = {
  fields: TFields;
  render: (values?: FormRenderValuesFor<TFields>) => string;
  section: (
    id: FormSectionId<TFields>,
    values?: FormRenderValuesFor<TFields>,
  ) => string;
  validate: (form: FormParams) => ValidationResult<FormValuesFor<TFields>>;
};

/** Define a typed form schema that can render and validate from one source. */
export const defineForm = <TFields extends FormFieldDefinitions>(config: {
  fields: TFields;
  validate?: (values: FormValuesFor<TFields>) => string | null;
}): FormDefinition<TFields> => {
  const fields = config.fields;
  for (const field of fields) {
    if (field.type === "select") {
      requireChoiceOptions(field.label, field.options);
    } else if (field.type === "checkbox-group") {
      requireCheckboxOptions(field.label, field.options);
    }
  }

  const validate = (
    form: FormParams,
  ): ValidationResult<FormValuesFor<TFields>> => {
    const base = validateForm<FormValuesFor<TFields>>(form, fields);
    if (!base.valid) return base;
    const error = config.validate?.(base.values);
    return error ? { error, valid: false } : base;
  };

  const render = (values: FormRenderValuesFor<TFields> = {}): string =>
    renderFields(fields, values as FieldValues);

  const section = (
    id: FormSectionId<TFields>,
    values: FormRenderValuesFor<TFields> = {},
  ): string => {
    const boxes = fields.filter((field) => field.section === id);
    if (boxes.length === 0) throw new Error(`Unknown section: ${id}`);
    return renderFields(boxes, values as FieldValues);
  };

  return { fields, render, section, validate };
};

/** Wrap a per-request fields builder in the per-request form getter a fields
 *  module ends with. Every call builds a fresh form from a fresh field list,
 *  so translated labels follow the active request. The getter takes the same
 *  arguments as the fields builder it wraps. */
export const defineFieldsForm =
  <TArgs extends readonly unknown[], TFields extends FormFieldDefinitions>(
    getFields: (...args: TArgs) => TFields,
    validate?: (values: FormValuesFor<TFields>) => string | null,
  ): ((...args: TArgs) => FormDefinition<TFields>) =>
  (...args) =>
    defineForm({
      fields: getFields(...args),
      ...(validate ? { validate } : {}),
    });

/** The field shape `defineTextForm` builds: one required text box. */
type SingleTextField<TName extends string> = {
  readonly label: string;
  readonly name: TName;
  readonly placeholder: string;
  readonly required: true;
  readonly type: "text";
};

/** One required text box — the whole form for naming or renaming one thing. */
export const defineTextForm = <TName extends string>(
  label: string,
  name: TName,
  placeholder: string,
): FormDefinition<readonly [SingleTextField<TName>]> =>
  defineForm({
    fields: [
      { label, name, placeholder, required: true, type: "text" },
    ] as const,
  });

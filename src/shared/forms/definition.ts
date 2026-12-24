// effects: pure
import { requiredMapValue } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import {
  type Field,
  requireCheckboxOptions,
  requireChoiceOptions,
} from "#shared/forms/field.ts";
import { renderField, renderFields } from "#shared/forms/rendering.tsx";
import type { SecretFieldResult } from "#shared/forms/secret.ts";
import {
  type ValidationResult,
  validateForm,
} from "#shared/forms/validation.ts";
import type { FieldValues } from "#shared/forms/values.ts";

export type FormFieldDefinition = Readonly<Field>;
export type FormFieldDefinitions = readonly FormFieldDefinition[];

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

export type FormFieldValue<F extends FormFieldDefinition> = F extends {
  required: true;
}
  ? Exclude<ParsedFieldValue<F>, null>
  : ParsedFieldValue<F>;

type HiddenField<F extends FormFieldDefinition> = F extends { visible: false }
  ? F
  : never;

type ConditionallyVisibleField<F extends FormFieldDefinition> = F extends {
  visible: false;
}
  ? never
  : F extends { visible: boolean }
    ? boolean extends F["visible"]
      ? F
      : never
    : never;

type AlwaysVisibleField<F extends FormFieldDefinition> = Exclude<
  F,
  HiddenField<F> | ConditionallyVisibleField<F>
>;

export type FormValuesFor<TFields extends FormFieldDefinitions> = {
  [F in AlwaysVisibleField<TFields[number]> as F["name"]]: FormFieldValue<F>;
} & {
  [F in ConditionallyVisibleField<
    TFields[number]
  > as F["name"]]?: FormFieldValue<F>;
};

export type FormValues<TForm> = TForm extends
  | FormDefinition<infer TFields, infer _TContext>
  | ((...args: never[]) => FormDefinition<infer TFields, infer _TContext>)
  ? FormValuesFor<TFields>
  : never;

type FormSectionId<TFields extends FormFieldDefinitions> =
  TFields[number] extends infer TField
    ? TField extends { section: infer TSection extends string }
      ? TSection
      : never
    : never;

export interface FormSchema<TValues> {
  /** @unread-fields schema-driven: render and validate read declared fields. */
  fields: readonly Field[];
  validate: (form: FormParams) => ValidationResult<TValues>;
}

export type FormDefinition<
  TFields extends FormFieldDefinitions,
  TContext = undefined,
> = {
  fields: TFields;
  render: (values?: FormRenderValuesFor<TFields>) => string;
  renderField: (name: TFields[number]["name"], value?: string) => string;
  section: (
    id: FormSectionId<TFields>,
    values?: FormRenderValuesFor<TFields>,
  ) => string;
  validate: (
    form: FormParams,
    context?: TContext,
  ) => ValidationResult<FormValuesFor<TFields>>;
};

/** Define a typed form schema that can render and validate from one source. */
export const defineForm = <
  TFields extends FormFieldDefinitions,
  TContext = undefined,
>(config: {
  fields: TFields;
  validate?: (
    values: FormValuesFor<TFields>,
    context: TContext,
  ) => string | null;
}): FormDefinition<TFields, TContext> => {
  const fields = config.fields;
  for (const field of fields) {
    if (field.type === "select") {
      requireChoiceOptions(field.label, field.options);
    } else if (field.type === "checkbox-group") {
      requireCheckboxOptions(field.label, field.options);
    }
  }
  const fieldMap = new Map(fields.map((field) => [field.name, field]));
  const sectionIds = [
    ...new Set(
      fields.flatMap((field) =>
        field.section === undefined ? [] : [field.section],
      ),
    ),
  ] as FormSectionId<TFields>[];

  const fieldByName = (name: TFields[number]["name"]): Field =>
    requiredMapValue(fieldMap, name);

  const validate = (
    form: FormParams,
    context?: TContext,
  ): ValidationResult<FormValuesFor<TFields>> => {
    const base = validateForm<FormValuesFor<TFields>>(form, fields);
    if (!base.valid) return base;
    const values = base.values;

    if (config.validate) {
      const error = config.validate(values, context as TContext);
      if (error) return { error, valid: false };
    }
    return { valid: true, values };
  };

  const render = (values: FormRenderValuesFor<TFields> = {}): string =>
    renderFields(fields, values as FieldValues);

  const section = (
    id: FormSectionId<TFields>,
    values: FormRenderValuesFor<TFields> = {},
  ): string => {
    if (!sectionIds.includes(id)) throw new Error(`Unknown section: ${id}`);
    return renderFields(
      fields.filter((field) => field.section === id),
      values as FieldValues,
    );
  };

  return {
    fields: config.fields,
    render,
    renderField: (name, value = "") => renderField(fieldByName(name), value),
    section,
    validate,
  };
};

/** Wrap a per-request fields builder in the per-request form getter a fields
 *  module ends with. Every call builds a fresh form from a fresh field list,
 *  so translated labels follow the active request. The getter takes the same
 *  arguments as the fields builder it wraps. */
export const defineFieldsForm =
  <TArgs extends readonly unknown[], TFields extends FormFieldDefinitions>(
    getFields: (...args: TArgs) => TFields,
  ): ((...args: TArgs) => FormDefinition<TFields>) =>
  (...args) =>
    defineForm({ fields: getFields(...args) });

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

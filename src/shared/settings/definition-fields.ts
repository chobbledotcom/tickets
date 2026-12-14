// effects: pure
/**
 * The `#shared/forms` field list for a settings form definition. It names
 * every box, choice, flag, secret, and hidden field the form posts, with its
 * caps, bounds, and refusal copy.
 */

import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import {
  type ChoiceOptions,
  type Field,
  requireChoiceOptions,
  whenDefined,
} from "#shared/forms/field.ts";
import type { SecretFieldResult } from "#shared/forms/secret.ts";
import {
  type ValidationResult,
  validateForm,
} from "#shared/forms/validation.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type {
  FieldSpec,
  RadiosFieldSpec,
  SelectFieldSpec,
  SettingsFormConfig,
} from "#shared/settings/form-schema.ts";

/** The values that a choice field offers, fixed or built at request time. */
type OfferedValue<Options> = Options extends () => readonly {
  value: infer Value;
}[]
  ? Value
  : Options extends readonly { value: infer Value }[]
    ? Value
    : never;

/** The value that one field of a multi-field form gives its saver. A choice
 *  with an `invalidKey` gives only a value that it offers. */
type FieldValue<Field> = Field extends { kind: "checkbox" }
  ? boolean
  : Field extends { kind: "secret" | "passphrase" | "secretTextarea" }
    ? SecretFieldResult
    : Field extends { invalidKey: string; options: infer Options }
      ? OfferedValue<Options>
      : string;

type DefinitionFieldValues<Fields extends readonly FieldSpec[]> = {
  [Field in Fields[number] as Field["fieldName"]]: FieldValue<Field>;
};

/** What a settings form gives its saver. A multi-field form gives one value
 *  for each field. An on/off form gives a flag. A required number form gives
 *  a number. Every other single-field form gives its text. */
export type SettingsFormValues<Definition> = Definition extends {
  kind: "boolean";
}
  ? boolean
  : Definition extends { fields: infer Fields extends readonly FieldSpec[] }
    ? DefinitionFieldValues<Fields>
    : Definition extends { kind: "text"; inputType: "number"; required: true }
      ? number
      : string;

const choiceFieldOptions = (
  name: string,
  options: RadiosFieldSpec["options"] | SelectFieldSpec["options"],
): ChoiceOptions =>
  requireChoiceOptions(
    name,
    typeof options === "function"
      ? options()
      : options.map((option) => ({
          label: t(option.labelKey),
          value: option.value,
        })),
  );

const labeledSpec = (spec: { fieldName: string; labelKey: string }) => ({
  label: t(spec.labelKey),
  name: spec.fieldName,
});

const selectField = (spec: SelectFieldSpec): Field => {
  const base = labeledSpec(spec);
  const options = choiceFieldOptions(spec.fieldName, spec.options);
  if (spec.invalidKey === undefined) {
    return { ...base, allowUnknown: true, options, type: "select" };
  }
  const message = t(spec.invalidKey);
  return {
    ...base,
    invalidMessage: message,
    options,
    required: true,
    requiredMessage: message,
    type: "select",
  };
};

const specField = (spec: FieldSpec): Field => {
  switch (spec.kind) {
    case "input":
      return { ...labeledSpec(spec), type: spec.inputType };
    case "numericText":
      return {
        ...labeledSpec(spec),
        pattern: spec.pattern,
        raw: true,
        type: "text",
      };
    case "passphrase":
    case "secret":
      return {
        ...labeledSpec(spec),
        maxlength: spec.maxlength,
        secret: true,
        type: "password",
      };
    case "secretTextarea":
      return {
        ...labeledSpec(spec),
        maxlength: MAX_TEXTAREA_LENGTH,
        secret: true,
        type: "textarea",
      };
    case "checkbox":
      return { ...labeledSpec(spec), type: "checkbox" };
    case "hidden":
      return { label: "", name: spec.fieldName, type: "hidden" };
    case "radios": {
      const message = t(spec.invalidKey);
      return {
        invalidMessage: message,
        label: "",
        name: spec.fieldName,
        options: choiceFieldOptions(spec.fieldName, spec.options),
        required: true,
        requiredMessage: message,
        type: "radio",
      };
    }
    case "select":
      return selectField(spec);
  }
};

export const settingsDefinitionFields = (
  definition: SettingsFormConfig,
): readonly Field[] => {
  if (definition.kind === "boolean") {
    return [
      {
        label: t(
          definition.copy.labelKey === undefined
            ? "common.enabled"
            : definition.copy.labelKey,
        ),
        name: definition.fieldName,
        type: "checkbox",
      },
    ];
  }
  if (definition.kind === "fields") {
    return definition.fields.map(specField);
  }
  const base = {
    label: t(definition.copy.labelKey),
    name: definition.fieldName,
  };
  if (definition.kind === "textarea") {
    return [
      {
        ...base,
        ...(definition.markdownPreview && { markdown: true }),
        type: "textarea",
      },
    ];
  }
  return [
    {
      ...base,
      type: definition.inputType,
      // The declared bounds and requiredness travel with the field so the
      // POST guard and the rendered input read one declaration.
      ...whenDefined("min", definition.min),
      ...whenDefined("max", definition.max),
      ...whenDefined("required", definition.required),
      ...whenDefined(
        "requiredMessage",
        definition.requiredMessageKey === undefined
          ? undefined
          : t(definition.requiredMessageKey),
      ),
    },
  ];
};

/** Parse and validate one submitted settings form through `#shared/forms`. */
export const parseSettingsDefinition = <Definition extends SettingsFormConfig>(
  definition: Definition,
  form: FormParams,
): ValidationResult<SettingsFormValues<Definition>> => {
  const result = validateForm<Record<string, unknown>>(
    form,
    settingsDefinitionFields(definition),
  );
  if (!result.valid) return result;
  const values =
    definition.kind === "fields"
      ? result.values
      : result.values[definition.fieldName];
  return { valid: true, values: values as SettingsFormValues<Definition> };
};

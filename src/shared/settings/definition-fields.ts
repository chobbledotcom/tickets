// effects: pure
/**
 * The `#shared/forms` field list for a settings form definition. Single-field
 * forms declare their field directly. Multi-field forms translate each
 * declared field spec here.
 */

import { t } from "#i18n";
import {
  type ChoiceOptions,
  definedProperties,
  type Field,
  requireChoiceOptions,
} from "#shared/forms/field.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type {
  FieldSpec,
  RadiosFieldSpec,
  SelectFieldSpec,
  SettingsFormConfig,
} from "#shared/settings/form-schema.ts";

const strictChoice = (invalidKey: string) => {
  const message = t(invalidKey);
  return {
    invalidMessage: message,
    required: true as const,
    requiredMessage: message,
  };
};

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

const labeledSpec = (spec: Extract<FieldSpec, { labelKey: string }>) => ({
  label: t(spec.labelKey),
  name: spec.fieldName,
});

const selectField = (spec: SelectFieldSpec): Field => {
  const base = {
    ...labeledSpec(spec),
    options: choiceFieldOptions(spec.fieldName, spec.options),
    type: "select" as const,
  };
  return spec.invalidKey === undefined
    ? { ...base, allowUnknown: true }
    : { ...base, ...strictChoice(spec.invalidKey) };
};

const specField = (spec: FieldSpec): Field => {
  switch (spec.kind) {
    case "input":
      return {
        ...labeledSpec(spec),
        autocomplete: "off",
        ...definedProperties({
          placeholder:
            spec.placeholderKey === undefined
              ? spec.placeholder
              : t(spec.placeholderKey),
        }),
        type: spec.inputType,
      };
    case "numericText":
      return {
        ...labeledSpec(spec),
        autocomplete: "off",
        inputmode: "decimal",
        pattern: spec.pattern,
        raw: true,
        type: "text",
      };
    case "passphrase":
    case "secret":
      return {
        ...labeledSpec(spec),
        autocomplete: "off",
        maxlength: spec.maxlength,
        placeholder: t(spec.placeholderKey),
        secret: true,
        type: "password",
      };
    case "secretTextarea":
      return {
        ...labeledSpec(spec),
        maxlength: MAX_TEXTAREA_LENGTH,
        placeholder: spec.placeholder,
        rows: 4,
        secret: true,
        type: "textarea",
      };
    case "checkbox":
      return {
        ...labeledSpec(spec),
        ...definedProperties({
          hint: spec.hintKey === undefined ? undefined : t(spec.hintKey),
          labelClass: spec.labelClass,
        }),
        type: "checkbox",
      };
    case "hidden":
      return { label: "", name: spec.fieldName, type: "hidden" };
    case "radios":
      return {
        ...strictChoice(spec.invalidKey),
        label: "",
        name: spec.fieldName,
        options: choiceFieldOptions(spec.fieldName, spec.options),
        type: "radio",
      };
    case "select":
      return selectField(spec);
  }
};

export const settingsDefinitionFields = (
  definition: SettingsFormConfig,
): readonly Field[] =>
  definition.kind === "single"
    ? [definition.field()]
    : definition.fields.map(specField);

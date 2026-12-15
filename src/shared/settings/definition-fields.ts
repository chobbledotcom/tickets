// effects: pure
/**
 * The `#shared/forms` field list for a settings form definition. It names
 * every box, choice, flag, secret, and hidden field the form posts, with its
 * caps, bounds, render attributes, and refusal copy.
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

const tOptional = (key: string | undefined): string | undefined =>
  key === undefined ? undefined : t(key);

/** Copy that is either a catalog key or text built at render time. */
export const resolveCopy = (
  key: string | undefined,
  build: (() => string) | undefined,
): string | undefined => (key !== undefined ? t(key) : build?.());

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
          hint: tOptional(spec.hintKey),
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
): readonly Field[] => {
  if (definition.kind === "boolean") {
    return [
      {
        label: t(
          definition.copy.labelKey === undefined
            ? "common.enabled"
            : definition.copy.labelKey,
        ),
        labelClass: "checkbox",
        name: definition.fieldName,
        type: "checkbox",
      },
    ];
  }
  if (definition.kind === "fields") {
    return definition.fields.map(specField);
  }
  const placeholder = resolveCopy(
    definition.copy.placeholderKey,
    definition.copy.placeholderText,
  );
  const base = {
    label: t(definition.copy.labelKey),
    name: definition.fieldName,
    ...definedProperties({ placeholder }),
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
      autocomplete: "off",
      type: definition.inputType,
      // The declared bounds and constraints travel with the field so both the
      // POST guard and the rendered input read one declaration.
      ...definedProperties({
        defaultValue:
          definition.valueFallback === "placeholder" ? placeholder : undefined,
        max: definition.max,
        min: definition.min,
        minlength: definition.minlength,
        required: definition.required,
        requiredMessage: tOptional(definition.requiredMessageKey),
        step: definition.step,
      }),
    },
  ];
};

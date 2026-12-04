// effects: pure
/**
 * The length guard's view of a settings form definition: the boxes it posts
 * free text through, with the limits its rendered inputs carry.
 */

import { t } from "#i18n";
import type { Field } from "#shared/forms/field.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type {
  FieldSpec,
  SettingsFormConfig,
} from "#shared/settings/form-schema.ts";

/** The boxes one field spec posts free text through. Choices, flags, and
 *  hidden values post no free text. */
const specFields = (spec: FieldSpec): Field[] => {
  switch (spec.kind) {
    case "input":
      return [
        { label: t(spec.labelKey), name: spec.fieldName, type: spec.inputType },
      ];
    case "passphrase":
    case "secret":
      return [
        {
          label: t(spec.labelKey),
          maxlength: spec.maxlength,
          name: spec.fieldName,
          type: "password",
        },
      ];
    case "secretTextarea":
      return [
        {
          label: t(spec.labelKey),
          maxlength: MAX_TEXTAREA_LENGTH,
          name: spec.fieldName,
          type: "textarea",
        },
      ];
    case "checkbox":
    case "hidden":
    case "numericText":
    case "radios":
    case "select":
      return [];
  }
};

export const settingsDefinitionFields = (
  definition: SettingsFormConfig,
): readonly Field[] => {
  if (definition.kind === "boolean") return [];
  if (definition.kind === "fields")
    return definition.fields.flatMap(specFields);
  const base = {
    label: t(definition.copy.labelKey),
    name: definition.fieldName,
  };
  if (definition.kind === "textarea") {
    return [{ ...base, type: "textarea" }];
  }
  return [
    {
      ...base,
      type: definition.inputType,
      // The declared bounds travel with the field so the POST guard and the
      // rendered input read one declaration.
      ...(definition.min !== undefined && { min: definition.min }),
      ...(definition.max !== undefined && { max: definition.max }),
    },
  ];
};

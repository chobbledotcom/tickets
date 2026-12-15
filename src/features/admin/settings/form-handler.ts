/**
 * The save route of a settings form, built from its definition in
 * `#shared/settings/forms.ts`. Every field is read and checked through
 * `#shared/forms/validation.ts`, and the typed values go to the saver.
 */

import {
  type SaveFn,
  settingsFormRouteHandler,
  toggleMessage,
  type ValidateFn,
} from "#routes/admin/settings/helpers.ts";
import {
  applyDemoOverrides,
  type DemoFieldMap,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import type { SecretFieldResult } from "#shared/forms/secret.ts";
import {
  type ValidationResult,
  validateForm,
} from "#shared/forms/validation.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import type {
  SettingsField,
  SettingsFormConfig,
} from "#shared/settings/form-schema.ts";

type StrictChoiceValue<Field> = Field extends { allowUnknown: true }
  ? string
  : Field extends {
        type: "radio" | "select";
        options: readonly { value: infer Value extends string }[];
      }
    ? Value
    : string;

/** The value that one `#shared/forms` field gives its saver. */
type FieldValue<Field> = Field extends { type: "checkbox" }
  ? boolean
  : Field extends { secret: true }
    ? SecretFieldResult
    : Field extends { type: "number"; required: true }
      ? number
      : StrictChoiceValue<Field>;

type FieldValues<Fields extends readonly SettingsField[]> = {
  [Field in Fields[number] as Field["name"]]: FieldValue<Field>;
};

/** What a settings form gives its saver. A multi-field form gives one value
 *  for each field. An on/off form gives a flag. A required number form gives
 *  a number. Every other single-field form gives its text. */
export type SettingsFormValues<Definition> = Definition extends {
  kind: "single";
  field: () => infer Field;
}
  ? FieldValue<Field>
  : Definition extends {
        fields: () => infer Fields extends readonly SettingsField[];
      }
    ? FieldValues<Fields>
    : never;

/** What a form adds to its definition: how to store its values. The
 *  definition supplies the reads, the field checks, and the redirect. */
export type SettingsFormSaver<Values> = {
  /** Demo mode swaps these submitted fields for sample text before the read. */
  demoFields?: DemoFieldMap;
  validate?: ValidateFn<Values>;
  save: SaveFn<Values>;
  taskName?: string;
  /** The activity log line. Without it, the line comes from the form kind. */
  log?: (values: Values) => string;
};

const singleField = (field: Field) => ({
  fields: [field],
  singleName: field.name,
});

const parseDefinition = <Definition extends SettingsFormConfig>(
  definition: Definition,
  form: FormParams,
): ValidationResult<SettingsFormValues<Definition>> => {
  const { fields, singleName } =
    definition.kind === "single"
      ? singleField(definition.field())
      : { fields: definition.fields(), singleName: null };
  const result = validateForm<Record<string, unknown>>(form, fields);
  if (!result.valid) return result;
  const values =
    singleName === null ? result.values : result.values[singleName];
  return { valid: true, values: values as SettingsFormValues<Definition> };
};

/** The activity log line of a form whose saver names none. */
const kindLog = (definition: SettingsFormConfig, values: unknown): string => {
  if (typeof values === "boolean") {
    return toggleMessage(definition.routeLabel, values);
  }
  if (definition.kind === "fields" || values !== "") {
    return `${definition.routeLabel} updated`;
  }
  return `${definition.routeLabel} cleared`;
};

/** The owner-only POST route that saves one settings form. */
export const definitionHandler = <Definition extends SettingsFormConfig>(
  definition: Definition,
  saver: SettingsFormSaver<SettingsFormValues<Definition>>,
): RequestRoute =>
  settingsFormRouteHandler<SettingsFormValues<Definition>>({
    endpoint: definition.name,
    log: (values) =>
      saver.log ? saver.log(values) : kindLog(definition, values),
    parse: (form) => {
      if (saver.demoFields) applyDemoOverrides(form, saver.demoFields);
      return parseDefinition(definition, form);
    },
    save: saver.save,
    taskName: saver.taskName,
    validate: saver.validate,
  });

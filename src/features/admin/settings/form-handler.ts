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
import type {
  FormFieldDefinition,
  FormFieldDefinitions,
  FormFieldValue,
  FormValuesFor,
} from "#shared/forms/definition.ts";
import type { Field } from "#shared/forms/field.ts";
import { stripSensitiveSavedFields } from "#shared/forms/saved-data.ts";
import {
  type ValidationResult,
  validateForm,
} from "#shared/forms/validation.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";

/** What a settings form gives its saver. A multi-field form gives one value
 *  for each field. A single-field form gives its field's own validated value. */
export type SettingsFormValues<Definition> = Definition extends {
  kind: "single";
  field: () => infer Single extends FormFieldDefinition;
}
  ? FormFieldValue<Single>
  : Definition extends {
        fields: () => infer Fields extends FormFieldDefinitions;
      }
    ? FormValuesFor<Fields>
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
  stripSensitiveSavedFields(fields);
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

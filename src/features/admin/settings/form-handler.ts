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
import type { RequestRoute } from "#shared/response-steps.ts";
import {
  parseSettingsDefinition,
  type SettingsFormValues,
} from "#shared/settings/definition-fields.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";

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

/** The activity log line of a form whose saver names none. */
const kindLog = (definition: SettingsFormConfig, values: unknown): string => {
  if (definition.kind === "boolean") {
    return toggleMessage(definition.routeLabel, values === true);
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
      return parseSettingsDefinition(definition, form);
    },
    save: saver.save,
    taskName: saver.taskName,
    validate: saver.validate,
  });

/**
 * The save route of a settings form, built from its definition in
 * `#shared/settings/forms.ts`. Every field is read and checked through
 * `#shared/forms/validation.ts`, and the typed values go to the saver.
 */

import {
  type SaveFn,
  settingsFormRouteHandler,
  type ValidateFn,
} from "#routes/admin/settings/helpers.ts";
import {
  applyDemoOverrides,
  type DemoFieldMap,
} from "#shared/demo/overrides.ts";
import type { FormValuesFor } from "#shared/forms/definition.ts";
import { stripSensitiveSavedFields } from "#shared/forms/saved-data.ts";
import { validateForm } from "#shared/forms/validation.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";

export type SettingsFormValues<Definition extends SettingsFormConfig> =
  FormValuesFor<ReturnType<Definition["fields"]>>;

/** What a form adds to its definition: how to store its values. The
 *  definition supplies the reads, the field checks, and the redirect. */
export type SettingsFormSaver<Values> = {
  /** Demo mode swaps these submitted fields for sample text before the read. */
  demoFields?: DemoFieldMap;
  validate?: ValidateFn<Values>;
  save: SaveFn<Values>;
  taskName?: string;
  log?: (values: Values, label: string) => string;
};

/** The owner-only POST route that saves one settings form. */
export const definitionHandler = <Definition extends SettingsFormConfig>(
  definition: Definition,
  saver: SettingsFormSaver<SettingsFormValues<Definition>>,
): RequestRoute =>
  settingsFormRouteHandler<SettingsFormValues<Definition>>({
    endpoint: definition.name,
    log: (values) =>
      saver.log?.(values, definition.routeLabel) ??
      `${definition.routeLabel} updated`,
    parse: (form) => {
      if (saver.demoFields) applyDemoOverrides(form, saver.demoFields);
      const fields = definition.fields();
      stripSensitiveSavedFields(fields);
      return validateForm<SettingsFormValues<Definition>>(form, fields);
    },
    save: saver.save,
    taskName: saver.taskName,
    validate: saver.validate,
  });

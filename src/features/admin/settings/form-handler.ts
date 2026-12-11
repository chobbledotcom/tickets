/**
 * The save route of a settings form, built from its definition in
 * `#shared/settings/forms.ts`. The definition names each posted field and its
 * kind. This module reads every value by that kind. It refuses a choice that
 * the definition does not offer, and gives the typed values to the saver.
 */

import { t } from "#i18n";
import {
  isTicked,
  processSecretField,
  type SaveFn,
  type SecretFieldResult,
  settingsHandler,
  toggleMessage,
  type ValidateFn,
} from "#routes/admin/settings/helpers.ts";
import {
  applyDemoOverrides,
  type DemoFieldMap,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import { readSubmittedMarkdown } from "#shared/forms/submitted-value.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import type {
  FieldSpec,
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

type FieldValues<Fields extends readonly FieldSpec[]> = {
  [Field in Fields[number] as Field["fieldName"]]: FieldValue<Field>;
};

/** What a settings form gives its saver. A multi-field form gives one value
 *  for each field. An on/off form gives a flag. A text form gives its text. */
export type SettingsFormValues<Definition> = Definition extends {
  kind: "boolean";
}
  ? boolean
  : Definition extends { fields: infer Fields extends readonly FieldSpec[] }
    ? FieldValues<Fields>
    : string;

/** What a form adds to its definition: how to store its values. The
 *  definition supplies the reads, the choice checks, and the redirect. */
export type SettingsFormSaver<Values> = {
  /** Demo mode swaps these submitted fields for sample text before the read. */
  demoFields?: DemoFieldMap;
  validate?: ValidateFn<Values>;
  save: SaveFn<Values>;
  taskName?: string;
  /** The activity log line. Without it, the line comes from the form kind. */
  log?: (values: Values) => string;
};

const readText = (form: FormParams, name: string): string =>
  form.getString(name);

/** How each field kind of a multi-field form reads its posted value. */
const FIELD_READS: Record<
  FieldSpec["kind"],
  (form: FormParams, name: string) => unknown
> = {
  checkbox: isTicked,
  hidden: readText,
  input: readText,
  // The rate check reads the text exactly as typed.
  numericText: (form, name) => form.get(name) ?? "",
  passphrase: processSecretField,
  radios: readText,
  secret: processSecretField,
  secretTextarea: processSecretField,
  select: readText,
};

const readValues = (
  definition: SettingsFormConfig,
  form: FormParams,
): unknown => {
  if (definition.kind === "fields") {
    return Object.fromEntries(
      definition.fields.map((field) => [
        field.fieldName,
        FIELD_READS[field.kind](form, field.fieldName),
      ]),
    );
  }
  if (definition.kind === "boolean") {
    return isTicked(form, definition.fieldName);
  }
  if (definition.kind === "textarea" && definition.markdownPreview) {
    return readSubmittedMarkdown(form, definition.fieldName);
  }
  return form.getString(definition.fieldName);
};

/** The refusal message when a checked choice field holds a value that the
 *  field does not offer. */
const choiceRefusal = (
  field: FieldSpec,
  values: Record<string, unknown>,
): string | null => {
  if (field.kind !== "radios" && field.kind !== "select") return null;
  if (field.invalidKey === undefined) return null;
  const options =
    typeof field.options === "function" ? field.options() : field.options;
  const offered = options.map((option) => option.value);
  return offered.includes(String(values[field.fieldName]))
    ? null
    : t(field.invalidKey);
};

/** The message of the first refused choice, in field order. */
const firstChoiceRefusal = (
  definition: SettingsFormConfig,
  values: unknown,
): string | null => {
  if (definition.kind !== "fields") return null;
  // readValues gives a fields form one value for each field name.
  const posted = values as Record<string, unknown>;
  for (const field of definition.fields) {
    const refusal = choiceRefusal(field, posted);
    if (refusal !== null) return refusal;
  }
  return null;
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
  settingsHandler<SettingsFormValues<Definition>>({
    endpoint: definition.name,
    extract: (form) => {
      if (saver.demoFields) applyDemoOverrides(form, saver.demoFields);
      // readValues follows the same kinds that SettingsFormValues names.
      return readValues(definition, form) as SettingsFormValues<Definition>;
    },
    log: (values) =>
      saver.log ? saver.log(values) : kindLog(definition, values),
    save: saver.save,
    taskName: saver.taskName,
    validate: async (values) => {
      const refusal = firstChoiceRefusal(definition, values);
      if (refusal !== null || !saver.validate) return refusal;
      return await saver.validate(values);
    },
  });

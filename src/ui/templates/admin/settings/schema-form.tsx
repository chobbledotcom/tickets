// effects: pure
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { ChoiceField, Field } from "#shared/forms/field.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import { requireValue } from "#shared/required-value.ts";
import {
  resolveCopy,
  settingsDefinitionFields,
} from "#shared/settings/definition-fields.ts";
import type {
  FieldFormCopy,
  FieldSpec,
  FieldsSettingsFormConfig,
  FormCopyBase,
  HostOverride,
  PassphraseFieldSpec,
  SelectFieldSpec,
  SettingsFormConfig,
} from "#shared/settings/form-schema.ts";
import { SmallFormattingHint } from "#templates/components/formatting-hint.ts";
import { SelectField } from "#templates/components/select-field.tsx";
import { settingsSectionWith } from "#templates/components/settings-section.tsx";
import { textareaBody } from "#templates/components/textarea.tsx";

type StateFieldOf<Value> = Value extends {
  stateField: infer Field extends string;
}
  ? Field
  : Value extends { configuredStateField: infer Field extends string }
    ? Field
    : never;

type HostOverrideStateField<Definition> = Definition extends {
  hostOverride: HostOverride;
}
  ?
      | Definition["hostOverride"]["labelStateField"]
      | Definition["hostOverride"]["configuredStateField"]
  : never;

type FormStateField<Definition> =
  | (Definition extends {
      fields: readonly (infer Field)[];
    }
      ? StateFieldOf<Field>
      : StateFieldOf<Definition>)
  | HostOverrideStateField<Definition>;

type FitsState<Definition, State> =
  Exclude<FormStateField<Definition>, keyof State & string> extends never
    ? unknown
    : never;

const stateValue = (state: object, field: string): unknown =>
  (state as Record<string, unknown>)[field];

const stringState = (state: object, field: string): string =>
  String(stateValue(state, field) ?? "");

const booleanState = (state: object, field: string): boolean =>
  stateValue(state, field) === true;

/** `note` ends the description paragraph. */
const description = (copy: FormCopyBase, note: Child): Child => {
  const text = t(copy.descriptionKey, copy.params);
  const body = copy.descriptionHtml ? <Raw html={text} /> : text;
  // "block" copy carries its own block markup, so no paragraph wrapper.
  return copy.descriptionHtml === "block" ? (
    body
  ) : (
    <p>
      {body}
      {note}
    </p>
  );
};

const submitLabel = (copy: SettingsFormConfig["copy"]): string =>
  "submitLabelKey" in copy ? t(copy.submitLabelKey) : t("common.save");

const formSection = (
  definition: Pick<SettingsFormConfig, "copy" | "name">,
  children: Child,
  note?: Child,
): JSX.Element =>
  settingsSectionWith(
    {
      description: description(definition.copy, note),
      endpoint: definition.name,
      submitLabel: submitLabel(definition.copy),
      title: t(definition.copy.titleKey, definition.copy.params),
    },
    children,
  );

const footer = (copy: FieldFormCopy): JSX.Element | undefined => {
  const note = resolveCopy(copy.footerKey, copy.footerText);
  return note === undefined ? undefined : (
    <p>
      <small>{note}</small>
    </p>
  );
};

const singleField = (definition: SettingsFormConfig): Field =>
  requireValue(
    settingsDefinitionFields(definition)[0],
    `Missing field for ${definition.name}`,
  );

const rendered = (field: Field, value?: string): JSX.Element => (
  <Raw html={renderField(field, value)} />
);

const selectField = (
  spec: SelectFieldSpec,
  field: ChoiceField<"select">,
  state: object,
): Child => {
  const select = (
    <SelectField
      id={spec.labelFor ? field.name : undefined}
      name={field.name}
      options={field.options}
      value={stringState(state, spec.stateField)}
    />
  );
  return spec.labelFor ? (
    [<label for={field.name}>{field.label}</label>, select]
  ) : (
    <label>
      {field.label}
      {select}
    </label>
  );
};

const passphraseField = (
  spec: PassphraseFieldSpec,
  state: object,
): JSX.Element => {
  const limits = { maxlength: spec.maxlength, name: spec.fieldName };
  return (
    <label>
      {t(spec.labelKey)}
      <input
        autocomplete="off"
        minlength={spec.minlength}
        {...limits}
        placeholder={t(spec.placeholderKey)}
        type="password"
        value={
          booleanState(state, spec.configuredStateField)
            ? MASK_SENTINEL
            : undefined
        }
      />
      <Raw html={t(spec.helpHtmlKey)} />
    </label>
  );
};

const fieldStateValue = (
  spec: FieldSpec,
  state: object,
): string | undefined => {
  if (spec.kind === "checkbox") {
    return booleanState(state, spec.stateField) ? "true" : undefined;
  }
  if ("configuredStateField" in spec) {
    return booleanState(state, spec.configuredStateField)
      ? MASK_SENTINEL
      : undefined;
  }
  return stringState(state, spec.stateField);
};

const renderSpec = (spec: FieldSpec, field: Field, state: object): Child => {
  if (spec.kind === "passphrase") return passphraseField(spec, state);
  if (spec.kind === "select") {
    return selectField(spec, field as ChoiceField<"select">, state);
  }
  return rendered(field, fieldStateValue(spec, state));
};

/** The sentence on the host's credentials: the site falls back to them until
 *  it saves its own, which then override them. Empty when the host has none. */
const hostOverrideNote = (
  override: HostOverride | undefined,
  state: object,
): string | undefined => {
  if (override === undefined) return;
  const hostLabel = stringState(state, override.labelStateField);
  if (!hostLabel) return;
  return booleanState(state, override.configuredStateField)
    ? ` Overriding: ${hostLabel}.`
    : ` Currently using: ${hostLabel}. Override below or leave empty to keep using host config.`;
};

/** The form's fields, in a wrapper when the schema gives the list a class. */
const fieldList = (
  definition: FieldsSettingsFormConfig,
  state: object,
): Child => {
  const fields = settingsDefinitionFields(definition);
  const controls = definition.fields.map((spec, index) =>
    renderSpec(
      spec,
      requireValue(fields[index], `Missing field for ${spec.fieldName}`),
      state,
    ),
  );
  return definition.fieldsClass === undefined ? (
    controls
  ) : (
    <fieldset class={definition.fieldsClass}>{controls}</fieldset>
  );
};

const fieldsForm = (
  definition: FieldsSettingsFormConfig,
  state: object,
): JSX.Element =>
  formSection(
    definition,
    [
      fieldList(definition, state),
      definition.copy.footerHtmlKey !== undefined ? (
        <Raw html={t(definition.copy.footerHtmlKey)} />
      ) : undefined,
    ],
    hostOverrideNote(definition.hostOverride, state),
  );

/** Render a settings form from its registry definition. The definition's
 * state fields must be real fields of the page state handed in. A typo'd or
 * misplaced definition then fails to compile instead of rendering blank. */
export const settingsForm = <
  const Definition extends SettingsFormConfig,
  State extends object,
>(
  definition: Definition & FitsState<Definition, State>,
  state: State,
): JSX.Element => {
  switch (definition.kind) {
    case "boolean":
      return formSection(
        definition,
        rendered(
          singleField(definition),
          booleanState(state, definition.stateField) ? "true" : undefined,
        ),
      );
    case "fields":
      return fieldsForm(definition, state);
    case "text": {
      const field = singleField(definition);
      const saved = stringState(state, definition.stateField);
      return formSection(definition, [
        rendered(field, saved || field.defaultValue || ""),
        footer(definition.copy),
      ]);
    }
    case "textarea": {
      const field = singleField(definition);
      const withHint =
        definition.copy.labelHint === "formatting"
          ? {
              ...field,
              labelSuffixHtml: String(
                <p>
                  <SmallFormattingHint />
                </p>,
              ),
            }
          : field;
      return formSection(
        definition,
        rendered(
          withHint,
          textareaBody(stringState(state, definition.stateField)),
        ),
      );
    }
  }
};

/** Several settings forms in one block. */
export const settingsForms = <
  const Definitions extends readonly SettingsFormConfig[],
  State extends object,
>(
  definitions: Definitions & {
    [Index in keyof Definitions]: Definitions[Index] &
      FitsState<Definitions[Index], State>;
  },
  state: State,
): JSX.Element => (
  <>{definitions.map((definition) => settingsForm(definition, state))}</>
);

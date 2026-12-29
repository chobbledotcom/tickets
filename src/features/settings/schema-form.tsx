// effects: pure
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { Field } from "#shared/forms/field.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import type {
  FieldsSettingsFormConfig,
  FormCopyBase,
  HostOverride,
  SchemaSettingsFormConfig,
  SettingsField,
  SingleFormCopy,
  SingleSettingsFormConfig,
} from "#shared/settings/form-schema.ts";
import { settingsSectionWith } from "#templates/components/settings-section.tsx";
import { textareaBody } from "#templates/components/textarea.tsx";

type FieldStateName<Entry> = Entry extends {
  configuredStateField: infer Field extends string;
}
  ? Field
  : Entry extends { name: infer Field extends string }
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
      fields: () => readonly (infer Entry)[];
    }
      ? FieldStateName<Entry>
      : Definition extends { stateField: infer Field extends string }
        ? Field
        : never)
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

const submitLabel = (copy: SchemaSettingsFormConfig["copy"]): string =>
  copy.submitLabelKey !== undefined ? t(copy.submitLabelKey) : t("common.save");

const formSection = (
  definition: Pick<SchemaSettingsFormConfig, "copy" | "name">,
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

const footer = (copy: SingleFormCopy): JSX.Element | undefined => {
  const note =
    copy.footerKey !== undefined ? t(copy.footerKey) : copy.footerText?.();
  return note === undefined ? undefined : (
    <p>
      <small>{note}</small>
    </p>
  );
};

const rendered = (field: Field, value?: string): JSX.Element => (
  <Raw html={renderField(field, value)} />
);

const fieldStateValue = (
  field: SettingsField,
  state: object,
  stateField = field.name,
): string | undefined => {
  if (field.type === "checkbox") {
    return booleanState(state, stateField) ? "true" : undefined;
  }
  if (field.configuredStateField !== undefined) {
    return booleanState(state, field.configuredStateField)
      ? MASK_SENTINEL
      : undefined;
  }
  const saved = stringState(state, stateField);
  if (field.type === "textarea") return textareaBody(saved);
  return saved || field.defaultValue || undefined;
};

const singleForm = (
  definition: SingleSettingsFormConfig,
  state: object,
): JSX.Element => {
  const field = definition.field();
  return formSection(definition, [
    rendered(field, fieldStateValue(field, state, definition.stateField)),
    footer(definition.copy),
  ]);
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
  const controls = definition
    .fields()
    .map((field) => rendered(field, fieldStateValue(field, state)));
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
  const Definition extends SchemaSettingsFormConfig,
  State extends object,
>(
  definition: Definition & FitsState<Definition, State>,
  state: State,
): JSX.Element =>
  definition.kind === "single"
    ? singleForm(definition, state)
    : fieldsForm(definition, state);

/** Several settings forms in one block. */
export const settingsForms = <
  const Definitions extends readonly SchemaSettingsFormConfig[],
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

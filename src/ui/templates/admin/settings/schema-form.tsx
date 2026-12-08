// effects: pure
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { ChoiceOption } from "#shared/choice.ts";
import { settingsDefinitionFields } from "#shared/settings/definition-fields.ts";
import { settingsFieldAttributes } from "#shared/settings/fields.ts";
import type {
  BooleanSettingsFormConfig,
  CheckboxFieldSpec,
  FieldFormCopy,
  FieldSpec,
  FieldsSettingsFormConfig,
  FormCopyBase,
  HostOverride,
  InputFieldSpec,
  PassphraseFieldSpec,
  RadiosFieldSpec,
  SecretFieldSpec,
  SelectFieldSpec,
  SettingsFormConfig,
  TextareaSettingsFormConfig,
  TextSettingsFormConfig,
} from "#shared/settings/form-schema.ts";
import { CategoryMenuIllustration } from "#templates/admin/settings/category-menu-illustration.tsx";
import { SettingsCheckbox } from "#templates/admin/settings/settings-checkbox.tsx";
import { SmallFormattingHint } from "#templates/components/formatting-hint.ts";
import { MaskedInput } from "#templates/components/masked-input.tsx";
import { MaskedTextarea } from "#templates/components/masked-textarea.tsx";
import { RadioOption } from "#templates/components/radio-option.tsx";
import {
  choiceOptions,
  SelectField,
} from "#templates/components/select-field.tsx";
import { settingsSectionWith } from "#templates/components/settings-section.tsx";
import { TextField } from "#templates/components/text-field.tsx";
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

/** Copy that is either a catalog key or text built at render time. */
const resolveCopy = (
  key: string | undefined,
  build: (() => string) | undefined,
): string | undefined => (key !== undefined ? t(key) : build?.());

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

const labelHint = (copy: FieldFormCopy): JSX.Element | undefined =>
  copy.labelHint === "formatting" ? (
    <p>
      <SmallFormattingHint />
    </p>
  ) : undefined;

const placeholderFor = (copy: FieldFormCopy): string | undefined =>
  resolveCopy(copy.placeholderKey, copy.placeholderText);

const fieldAttributes = (
  definition: TextSettingsFormConfig | TextareaSettingsFormConfig,
) => ({
  ...settingsFieldAttributes(
    settingsDefinitionFields(definition),
    definition.fieldName,
  ),
  placeholder: placeholderFor(definition.copy),
});

/** The saved value. A form with a "placeholder" fallback shows its
 *  placeholder instead when nothing is saved yet. */
const textValue = (
  definition: TextSettingsFormConfig,
  state: object,
): string | undefined => {
  const value = stringState(state, definition.stateField);
  return definition.valueFallback === "placeholder"
    ? value || placeholderFor(definition.copy)
    : value;
};

const textForm = (
  definition: TextSettingsFormConfig,
  state: object,
): JSX.Element =>
  formSection(definition, [
    <TextField
      label={t(definition.copy.labelKey)}
      max={definition.max}
      min={definition.min}
      minlength={definition.minlength}
      {...fieldAttributes(definition)}
      required={definition.required}
      step={definition.step}
      type={definition.inputType}
      value={textValue(definition, state)}
    />,
    footer(definition.copy),
  ]);

const textareaForm = (
  definition: TextareaSettingsFormConfig,
  state: object,
): JSX.Element =>
  formSection(
    definition,
    <label>
      {t(definition.copy.labelKey)}
      {labelHint(definition.copy)}
      <textarea
        data-markdown-preview={definition.markdownPreview}
        {...fieldAttributes(definition)}
      >
        {textareaBody(stringState(state, definition.stateField))}
      </textarea>
    </label>,
  );

const booleanForm = (
  definition: BooleanSettingsFormConfig,
  state: object,
): JSX.Element =>
  formSection(
    definition,
    <SettingsCheckbox
      checked={booleanState(state, definition.stateField)}
      label={t(definition.copy.labelKey ?? "common.enabled")}
      labelClass="checkbox"
      name={definition.fieldName}
    />,
  );

const radiosGroup = <Option extends ChoiceOption>(
  spec: RadiosFieldSpec,
  state: object,
  className: string,
  options: readonly Option[],
  renderBody: (option: Option) => Child,
): JSX.Element => (
  <fieldset class={className}>
    {options.map((option) => (
      <RadioOption
        checked={stringState(state, spec.stateField) === option.value}
        name={spec.fieldName}
        value={option.value}
      >
        {renderBody(option)}
      </RadioOption>
    ))}
  </fieldset>
);

const radiosField = (spec: RadiosFieldSpec, state: object): JSX.Element =>
  spec.preview === "categoryMenu"
    ? radiosGroup(
        spec,
        state,
        "radios category-menu-options",
        spec.options,
        (option) => [
          <span class="category-menu-option-label">{t(option.labelKey)}</span>,
          <CategoryMenuIllustration mode={option.value} />,
        ],
      )
    : radiosGroup(spec, state, "radios", spec.options, (option) =>
        t(option.labelKey),
      );

const checkboxField = (spec: CheckboxFieldSpec, state: object): Child => [
  <SettingsCheckbox
    checked={booleanState(state, spec.stateField)}
    label={t(spec.labelKey)}
    labelClass={spec.labelClass}
    name={spec.fieldName}
  />,
  spec.hintKey !== undefined ? <small>{t(spec.hintKey)}</small> : undefined,
];

const selectField = (spec: SelectFieldSpec, state: object): Child => {
  const select = (
    <SelectField
      id={spec.labelFor ? spec.fieldName : undefined}
      name={spec.fieldName}
      options={
        typeof spec.options === "function"
          ? spec.options()
          : choiceOptions(spec.options)
      }
      value={stringState(state, spec.stateField)}
    />
  );
  return spec.labelFor ? (
    [<label for={spec.fieldName}>{t(spec.labelKey)}</label>, select]
  ) : (
    <label>
      {t(spec.labelKey)}
      {select}
    </label>
  );
};

const secretField = (spec: SecretFieldSpec, state: object): JSX.Element => (
  <MaskedInput
    configured={booleanState(state, spec.configuredStateField)}
    label={t(spec.labelKey)}
    maxlength={spec.maxlength}
    name={spec.fieldName}
    placeholder={t(spec.placeholderKey)}
  />
);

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

const inputField = (spec: InputFieldSpec, state: object): JSX.Element => (
  <TextField
    label={t(spec.labelKey)}
    name={spec.fieldName}
    placeholder={
      spec.placeholderKey === undefined
        ? spec.placeholder
        : t(spec.placeholderKey)
    }
    type={spec.inputType}
    value={stringState(state, spec.stateField)}
  />
);

const renderField = (spec: FieldSpec, state: object): Child => {
  switch (spec.kind) {
    case "input":
      return inputField(spec, state);
    case "passphrase":
      return passphraseField(spec, state);
    case "secretTextarea":
      return (
        <MaskedTextarea
          configured={booleanState(state, spec.configuredStateField)}
          labelKey={spec.labelKey}
          name={spec.fieldName}
          placeholder={spec.placeholder}
        />
      );
    case "hidden":
      return (
        <input
          name={spec.fieldName}
          type="hidden"
          value={stringState(state, spec.stateField)}
        />
      );
    case "numericText":
      return (
        <TextField
          inputmode="decimal"
          label={t(spec.labelKey)}
          name={spec.fieldName}
          pattern={spec.pattern}
          type="text"
          value={stringState(state, spec.stateField)}
        />
      );
    case "checkbox":
      return checkboxField(spec, state);
    case "radios":
      return radiosField(spec, state);
    case "secret":
      return secretField(spec, state);
    case "select":
      return selectField(spec, state);
  }
};

/** The sentence on the host's credentials: the site falls back to them until
 *  it saves its own, which then override them. Empty when the host has none. */
const hostOverrideNote = (
  override: HostOverride | undefined,
  state: object,
): string => {
  if (override === undefined) return "";
  const hostLabel = stringState(state, override.labelStateField);
  if (!hostLabel) return "";
  return booleanState(state, override.configuredStateField)
    ? ` Overriding: ${hostLabel}.`
    : ` Currently using: ${hostLabel}. Override below or leave empty to keep using host config.`;
};

/** The form's fields, in a wrapper when the schema gives the list a class. */
const fieldList = (
  definition: FieldsSettingsFormConfig,
  state: object,
): Child => {
  const fields = definition.fields.map((spec) => renderField(spec, state));
  return definition.fieldsClass === undefined ? (
    fields
  ) : (
    <fieldset class={definition.fieldsClass}>{fields}</fieldset>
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
  /* jscpd:ignore-start -- exhaustive union switch dispatch matching renderField */
  switch (definition.kind) {
    case "boolean":
      return booleanForm(definition, state);
    case "fields":
      return fieldsForm(definition, state);
    case "text":
      return textForm(definition, state);
    case "textarea":
      return textareaForm(definition, state);
  }
  /* jscpd:ignore-end */
};

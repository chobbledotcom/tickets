// effects: pure
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { getFlashFormId } from "#shared/flash-context.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import {
  getSavedFormData,
  savedFieldValueOrNull,
} from "#shared/forms/saved-data.ts";
import { settingsFormId } from "#shared/settings/endpoints.ts";
import type {
  HostOverride,
  SettingsField,
  SettingsFormConfig,
} from "#shared/settings/form-schema.ts";
import { safeSmsServerDraft } from "#shared/sms/server.ts";
import { settingsSectionWith } from "#templates/components/settings-section.tsx";
import { textareaBody } from "#templates/components/textarea.tsx";

type FieldStateName<Entry extends SettingsField> = Entry extends {
  stateField: string;
}
  ? Entry["stateField"]
  : Entry["name"];

type HostOverrideStateField<Definition> = Definition extends {
  hostOverride: HostOverride;
}
  ?
      | Definition["hostOverride"]["labelStateField"]
      | Definition["hostOverride"]["configuredStateField"]
  : never;

type FormStateField<Definition extends SettingsFormConfig> =
  | FieldStateName<ReturnType<Definition["fields"]>[number]>
  | HostOverrideStateField<Definition>;

type FitsState<Definition extends SettingsFormConfig, State> =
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
const description = (copy: SettingsFormConfig["copy"], note: Child): Child => {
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

const footer = (copy: SettingsFormConfig["copy"]): JSX.Element | undefined => {
  if (copy.footerHtmlKey !== undefined) {
    return <Raw html={t(copy.footerHtmlKey)} />;
  }
  const note =
    copy.footerKey !== undefined ? t(copy.footerKey) : copy.footerText?.();
  return note === undefined ? undefined : (
    <p>
      <small>{note}</small>
    </p>
  );
};

const settingsDraftOrNull = (
  field: SettingsField,
  formId: string,
): string | null => {
  const draft = savedFieldValueOrNull(field, formId);
  if (draft !== null) {
    if (field.name === "smsGatewayBaseUrl") return safeSmsServerDraft(draft);
    return field.type === "textarea" ? textareaBody(draft) : draft;
  }
  // Never give an incomplete edit a newer hidden expectation.
  if (
    field.type === "hidden" &&
    getFlashFormId() === formId &&
    getSavedFormData()
  )
    return "";
  return null;
};

const fieldStateValue = (
  field: SettingsField,
  state: object,
  formId: string,
): string | undefined => {
  const draft = settingsDraftOrNull(field, formId);
  if (draft !== null) return draft;
  const stateField = field.stateField ?? field.name;
  if (field.type === "checkbox") {
    return booleanState(state, stateField) ? "true" : undefined;
  }
  if (field.secret) {
    return booleanState(state, stateField) ? MASK_SENTINEL : undefined;
  }
  const saved = stringState(state, stateField);
  if (field.type === "textarea") return textareaBody(saved);
  return saved || field.defaultValue || undefined;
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
const fieldList = (definition: SettingsFormConfig, state: object): Child => {
  const formId = settingsFormId(definition.name);
  const controls = definition
    .fields()
    .map((field) => (
      <Raw html={renderField(field, fieldStateValue(field, state, formId))} />
    ));
  return definition.fieldsClass === undefined ? (
    controls
  ) : (
    <fieldset class={definition.fieldsClass}>{controls}</fieldset>
  );
};

const renderSettingsForm = (
  definition: SettingsFormConfig,
  state: object,
): JSX.Element => {
  const { copy, hostOverride, name } = definition;
  return settingsSectionWith(
    {
      description: description(copy, hostOverrideNote(hostOverride, state)),
      endpoint: name,
      submitLabel: t(copy.submitLabelKey ?? "common.save"),
      title: t(copy.titleKey, copy.params),
    },
    [fieldList(definition, state), footer(copy)],
  );
};

/** Every field must name a key in the page state. */
export const settingsForm = <
  const Definition extends SettingsFormConfig,
  State extends object,
>(
  definition: Definition & FitsState<Definition, State>,
  state: State,
): JSX.Element => renderSettingsForm(definition, state);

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
  <>{definitions.map((definition) => renderSettingsForm(definition, state))}</>
);

// effects: pure
/**
 * The shapes a settings form definition can take. The registry in
 * `forms.ts` declares the forms. The renderer in
 * `src/ui/templates/admin/settings/schema-form.tsx` turns them into markup.
 */

import type { ChoiceOption } from "#shared/choice.ts";
import type { SelectOption } from "#shared/forms/rendering.tsx";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";
import type { SettingChoice } from "#shared/settings/values.ts";

export type FormCopyBase = {
  titleKey: string;
  descriptionKey: string;
  params?: Record<string, unknown>;
  /** `true` renders the trusted-HTML description inside the usual paragraph.
   * `"block"` renders it bare, for catalog values carrying their own block
   * markup (their own `<p>` tags). */
  descriptionHtml?: true | "block";
};

export type FieldFormCopy = FormCopyBase & {
  labelKey: string;
  labelHint?: "formatting";
  /** Placeholder: a catalog key, or text built at render time (for example a
   * default template). Set at most one. Omit both for no placeholder. */
  placeholderKey?: string;
  placeholderText?: () => string;
  submitLabelKey: string;
  /** Small note under the field: a catalog key, or text built at render time. */
  footerKey?: string;
  footerText?: () => string;
};

/** What every settings form declares, whatever its shape: the endpoint that
 *  it posts to, and its heading copy. The endpoint gives its page and id. */
type SettingsFormIdentity<Copy extends FormCopyBase> = {
  name: SettingsEndpointName;
  routeLabel: string;
  copy: Copy;
};

/** A form that edits exactly one setting through one form field. */
type SettingsFormBase<Copy extends FormCopyBase> =
  SettingsFormIdentity<Copy> & {
    fieldName: string;
    stateField: string;
  };

export type TextSettingsFormConfig = SettingsFormBase<FieldFormCopy> & {
  kind: "text";
  inputType: "email" | "text" | "number" | "url";
  /** Input constraints, forwarded to the rendered field as-is. The POST
   *  guard also reads min and max as the server-side bounds. */
  min?: number;
  max?: number;
  step?: string;
  minlength?: number;
  required?: true;
  /** Show the placeholder as the value when nothing is saved yet. */
  valueFallback?: "placeholder";
};

export type TextareaSettingsFormConfig = SettingsFormBase<FieldFormCopy> & {
  kind: "textarea";
  markdownPreview?: true;
};

export type BooleanSettingsFormConfig = SettingsFormBase<
  FormCopyBase & { labelKey?: string }
> & {
  kind: "boolean";
};

/** One field inside a multi-field form. */
type FieldSpecBase = {
  fieldName: string;
  stateField: string;
};

/** A radio group: one option per choice, no heading of its own. The save
 *  refuses any other posted value with the `invalidKey` message. A preview
 *  ties the option values to the setting's choice union at compile time. */
export type RadiosFieldSpec = FieldSpecBase & {
  kind: "radios";
  invalidKey: string;
} & (
    | {
        options: readonly ChoiceOption[];
        preview?: undefined;
      }
    | {
        options: readonly ChoiceOption<SettingChoice<"public_listings_mode">>[];
        preview: "categoryMenu";
      }
  );

/** A checkbox that posts `true` when ticked. */
export type CheckboxFieldSpec = FieldSpecBase & {
  kind: "checkbox";
  labelKey: string;
  /** Class for the wrapping label (omitted for an unstyled label). */
  labelClass?: string;
  /** Small plain note rendered after the checkbox. */
  hintKey?: string;
};

/** A dropdown. With `labelFor`, the label sits before the select and points
 *  at it by id. Without it, the label wraps the select. */
export type SelectFieldSpec = FieldSpecBase & {
  kind: "select";
  labelKey: string;
  labelFor?: true;
  /** The save refuses a value outside the options with this message. Without
   *  it, the posted text reaches the saver, which decides what an unknown
   *  value means. */
  invalidKey?: string;
  /** Fixed choices, or a build function for labels only known at render
   *  time (for example provider brand names). */
  options: readonly ChoiceOption[] | (() => readonly SelectOption[]);
};

/** A stored secret edited through a masked password input. */
export type SecretFieldSpec = {
  kind: "secret";
  maxlength: number;
  fieldName: string;
  labelKey: string;
  placeholderKey: string;
  /** Page-state flag saying whether a secret is already stored. */
  configuredStateField: string;
};

/** A stored passphrase in a masked password input. The browser asks for the
 *  shortest length. The route checks it again with its own message, so the
 *  length stays out of the field guard. */
export type PassphraseFieldSpec = Omit<SecretFieldSpec, "kind"> & {
  kind: "passphrase";
  minlength: number;
  /** Trusted catalog help shown inside the label, under the input. */
  helpHtmlKey: string;
};

/** A stored certificate or key, edited through a masked text area. */
export type SecretTextareaFieldSpec = {
  kind: "secretTextarea";
  fieldName: string;
  labelKey: string;
  /** The first line of the expected file, as an example. */
  placeholder: string;
  configuredStateField: string;
};

/** A text input that shows the saved value. */
export type InputFieldSpec = FieldSpecBase & {
  kind: "input";
  inputType: "email" | "text" | "url";
  labelKey: string;
  /** Placeholder: a catalog key, or an example value that is the same in
   *  every language. Set at most one. */
  placeholderKey?: string;
  placeholder?: string;
};

/** Decimal text keeps the submitted precision available to the route guard. */
export type NumericTextFieldSpec = FieldSpecBase & {
  kind: "numericText";
  labelKey: string;
  pattern: string;
};

/** A saved value used to reject a stale multi-field form. */
export type HiddenFieldSpec = FieldSpecBase & {
  kind: "hidden";
};

export type FieldSpec =
  | CheckboxFieldSpec
  | HiddenFieldSpec
  | InputFieldSpec
  | NumericTextFieldSpec
  | PassphraseFieldSpec
  | RadiosFieldSpec
  | SecretFieldSpec
  | SecretTextareaFieldSpec
  | SelectFieldSpec;

/** Credentials the host supplies, which the site falls back to until it saves
 *  its own. Names the page-state fields for the host's label and for whether
 *  the site has its own. */
export type HostOverride = {
  labelStateField: string;
  configuredStateField: string;
};

/** A form of several fields saved together. Its saver receives one value
 *  for each field. */
export type FieldsSettingsFormConfig = SettingsFormIdentity<
  FormCopyBase & {
    submitLabelKey: string;
    /** Trusted catalog note after the fields, with its own markup. */
    footerHtmlKey?: string;
  }
> & {
  kind: "fields";
  fields: readonly FieldSpec[];
  /** Class for a wrapper around the whole field list. Use `checkboxes` for a
   *  row of checkbox choices. */
  fieldsClass?: string;
  /** Adds the fall-back or override sentence to the description. */
  hostOverride?: HostOverride;
};

export type SettingsFormConfig =
  | BooleanSettingsFormConfig
  | FieldsSettingsFormConfig
  | TextSettingsFormConfig
  | TextareaSettingsFormConfig;

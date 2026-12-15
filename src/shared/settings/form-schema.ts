// effects: pure
/**
 * The shapes a settings form definition can take. The registry in
 * `forms.ts` declares the forms. The renderer in
 * `src/ui/templates/admin/settings/schema-form.tsx` turns them into markup.
 */

import type { Field } from "#shared/forms/field.ts";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";

export type FormCopyBase = {
  titleKey: string;
  descriptionKey: string;
  params?: Record<string, unknown>;
  /** `true` renders the trusted-HTML description inside the usual paragraph.
   * `"block"` renders it bare, for catalog values carrying their own block
   * markup (their own `<p>` tags). */
  descriptionHtml?: true | "block";
};

export type SingleFormCopy = FormCopyBase & {
  labelHint?: "formatting";
  submitLabelKey?: string;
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

/** A form that edits one setting through a single `#shared/forms` field. */
export type SingleSettingsFormConfig = SettingsFormIdentity<SingleFormCopy> & {
  kind: "single";
  stateField: string;
  field: () => Field;
};

/** Extra page-state and layout hints a multi-field settings entry can attach
 *  to a `#shared/forms` field. */
export type SettingsFieldExtras = {
  /** Page-state flag saying whether a stored secret is configured. */
  configuredStateField?: string;
  /** Trusted catalog help shown directly inside the label, under the input. */
  helpHtml?: string;
  /** Render the label before a select and point it at the select by id. */
  labelFor?: true;
};

export type SettingsField = Field & SettingsFieldExtras;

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
  fields: () => readonly SettingsField[];
  /** Class for a wrapper around the whole field list. Use `checkboxes` for a
   *  row of checkbox choices. */
  fieldsClass?: string;
  /** Adds the fall-back or override sentence to the description. */
  hostOverride?: HostOverride;
};

export type SettingsFormConfig =
  | FieldsSettingsFormConfig
  | SingleSettingsFormConfig;

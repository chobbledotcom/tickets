// effects: pure

import type { Field } from "#shared/forms/field.ts";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";

type SettingsFormCopy = {
  titleKey: string;
  descriptionKey: string;
  params?: Record<string, unknown>;
  /** `true` renders the trusted-HTML description inside the usual paragraph.
   * `"block"` renders it bare, for catalog values carrying their own block
   * markup (their own `<p>` tags). */
  descriptionHtml?: true | "block";
  submitLabelKey?: string;
  /** Small note under the field: a catalog key, or text built at render time. */
  footerKey?: string;
  footerText?: () => string;
  /** Trusted catalog note after the fields, with its own markup. */
  footerHtmlKey?: string;
};

/** A secret reads a configured flag. Other fields use their own name unless
 * the page stores the value under a different name. */
export type SettingsField = Field &
  (
    | { secret: true; stateField: string }
    | { secret?: never; stateField?: string }
  );

/** Credentials the host supplies, which the site falls back to until it saves
 *  its own. Names the page-state fields for the host's label and for whether
 *  the site has its own. */
export type HostOverride = {
  labelStateField: string;
  configuredStateField: string;
};

export type SettingsFormConfig = {
  name: SettingsEndpointName;
  routeLabel: string;
  copy: SettingsFormCopy;
  fields: () => readonly [SettingsField, ...SettingsField[]];
  /** Class for a wrapper around the whole field list. Use `checkboxes` for a
   *  row of checkbox choices. */
  fieldsClass?: string;
  /** Adds the fall-back or override sentence to the description. */
  hostOverride?: HostOverride;
};

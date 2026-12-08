// effects: pure
/**
 * Shared wrapper for an admin settings section. Sections with a bare `<h2>`, a
 * button mid-form, or a secondary action in a `<footer>` keep using
 * {@link CsrfForm} directly.
 */

import type { Child } from "#jsx/jsx-runtime.ts";
import {
  type SettingsEndpointName,
  settingsFormTarget,
} from "#shared/settings/endpoints.ts";
import { SaveForm } from "#templates/components/save-form.tsx";
import type { TitledBlock } from "#templates/components/titled-block.ts";

/** Where a section posts: a settings endpoint, or the action and id of the
 *  password form, which posts to the settings page itself. */
type SectionTarget =
  | { endpoint: SettingsEndpointName }
  | { action: string; id: string };

const targetOf = (target: SectionTarget): { action: string; id: string } =>
  "endpoint" in target ? settingsFormTarget(target.endpoint) : target;

export const SettingsSection = ({
  description,
  enctype,
  submitLabel,
  title,
  children,
  ...target
}: SectionTarget & {
  /** Intro paragraph(s) shown under the heading, inside the `.prose` block. */
  description?: Child;
  enctype?: string;
  submitLabel: string;
} & TitledBlock): JSX.Element => (
  <SaveForm {...targetOf(target)} enctype={enctype} submitLabel={submitLabel}>
    <div class="prose">
      <h2>{title}</h2>
      {description}
    </div>
    {children}
  </SaveForm>
);

/** The heading, intro, endpoint, and save-label a settings section needs,
 * carried as one object. Config-driven forms build (or already hold) this
 * shape and hand it straight to {@link settingsSectionWith}. */
export type SettingsSectionDetails = {
  endpoint: SettingsEndpointName;
  description?: Child;
  submitLabel: string;
  title: string;
};

/** Render a settings section from a details object plus its fields. */
export const settingsSectionWith = (
  details: SettingsSectionDetails,
  children: Child,
): JSX.Element => (
  <SettingsSection
    description={details.description}
    endpoint={details.endpoint}
    submitLabel={details.submitLabel}
    title={details.title}
  >
    {children}
  </SettingsSection>
);

// effects: pure
/**
 * Confirmation Email Template form for the Email templates page.
 */

import { t } from "#i18n";
import { guideHref } from "#templates/admin/guide-footer.tsx";
import type { AdvancedSettingsSection } from "#templates/admin/settings/advanced-state.ts";
import { emailTemplateFields } from "#templates/components/email-template-fields.tsx";
import {
  ANSWERS_LOOP_EXAMPLE,
  LOOP_EXAMPLE,
  TEMPLATE_VARIABLES,
} from "#templates/components/email-template-reference.tsx";
import { SettingsSection } from "#templates/components/settings-section.tsx";
import { TemplateVariableTable } from "#templates/components/template-variable-table.tsx";
import { defaultEmailTemplate } from "#templates/email/defaults.ts";

export const ConfirmationEmailTemplateForm: AdvancedSettingsSection = (s) => (
  <SettingsSection
    description={
      <p>
        Customise the registration confirmation email sent to attendees (
        <a href={guideHref("email-templates")}>template guide</a>). Uses{" "}
        <a href="https://liquidjs.com/" rel="noopener" target="_blank">
          Liquid
        </a>{" "}
        template syntax. Leave blank to use the default template.
      </p>
    }
    endpoint="emailTemplatesConfirmation"
    submitLabel={t("settings.advanced.save_confirmation_template")}
    title={t("settings.advanced.confirmation_email")}
  >
    <details>
      <summary>{t("settings.advanced.available_variables")}</summary>
      <TemplateVariableTable
        variables={TEMPLATE_VARIABLES.map(([code, key]) => [
          code,
          `settings.advanced.email_variables.${key}`,
        ])}
      />
      {/* jscpd:ignore-start -- static Liquid template example blocks */}
      <p>{t("settings.advanced.email_variables.example_intro")}</p>
      <pre>{LOOP_EXAMPLE}</pre>
      <p>{t("settings.advanced.email_variables.answers_example_intro")}</p>
      <pre>{ANSWERS_LOOP_EXAMPLE}</pre>
      {/* jscpd:ignore-end */}
      <p>{t("settings.advanced.email_variables.filters_note")}</p>
      <p>{t("settings.advanced.email_variables.not_available")}</p>
    </details>
    {emailTemplateFields("confirmation")(
      s.confirmationTemplates,
      defaultEmailTemplate("confirmation"),
    )}
  </SettingsSection>
);

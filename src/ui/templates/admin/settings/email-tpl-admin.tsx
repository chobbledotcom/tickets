// effects: pure
/**
 * Admin Notification Email Template form for the Email templates page.
 */

import { t } from "#i18n";
import { guideHref } from "#templates/admin/guide-footer.tsx";
import type { AdvancedSettingsSection } from "#templates/admin/settings/advanced-state.ts";
import { emailTemplateFields } from "#templates/components/email-template-fields.tsx";
import { SettingsSection } from "#templates/components/settings-section.tsx";
import { defaultEmailTemplate } from "#templates/email/defaults.ts";

export const AdminEmailTemplateForm: AdvancedSettingsSection = (s) => (
  <SettingsSection
    description={
      <p>
        Customise the notification email sent to the business email when a
        registration comes in (
        <a href={guideHref("email-templates")}>template guide</a>). Leave blank
        to use the default template.
      </p>
    }
    endpoint="emailTemplatesAdmin"
    submitLabel={t("settings.advanced.save_admin_notification_template")}
    title={t("settings.advanced.admin_notification_email")}
  >
    {emailTemplateFields("admin")(
      s.adminTemplates,
      defaultEmailTemplate("admin"),
    )}
  </SettingsSection>
);

/**
 * Admin email template settings routes - save custom email templates.
 * Owner-only access enforced via settingsHandler / withAuth
 */

import { settings } from "#db/settings.ts";
import { settingsHandler } from "#routes/admin/settings/helpers.ts";
import { validateEditableTemplate } from "#shared/editable-template.ts";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";
import type { EmailContent } from "#templates/email/shared.ts";
import type { EmailTemplateType } from "#types";

/** Handle POST /admin/settings/email-templates/:type - save custom email templates */
const validateTemplateFields = ({
  subject,
  html,
  text,
}: EmailContent): string | null => {
  for (const [name, value] of [
    ["subject", subject],
    ["html", html],
    ["text", text],
  ] as const) {
    if (value) {
      const error = validateEditableTemplate(value);
      if (error) return `Invalid template syntax in ${name}: ${error}`;
    }
  }
  return null;
};

/** The endpoint that saves each template. */
const TEMPLATE_ENDPOINTS: Record<EmailTemplateType, SettingsEndpointName> = {
  admin: "emailTemplatesAdmin",
  confirmation: "emailTemplatesConfirmation",
};

export const handleEmailTemplatePost = (type: EmailTemplateType) => {
  const label = type === "confirmation" ? "Confirmation" : "Admin notification";
  return settingsHandler<EmailContent>({
    endpoint: TEMPLATE_ENDPOINTS[type],
    extract: (form) => ({
      html: form.getString("html"),
      subject: form.getString("subject"),
      text: form.getString("text"),
    }),
    label: `${label} email template`,
    save: async ({ subject, html, text }) => {
      await Promise.all([
        settings.update.email.template(type, "subject", subject.trim()),
        settings.update.email.template(type, "html", html.trim()),
        settings.update.email.template(type, "text", text.trim()),
      ]);
    },
    validate: validateTemplateFields,
  });
};

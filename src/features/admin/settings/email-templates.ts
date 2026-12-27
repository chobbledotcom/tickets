/**
 * Admin email template settings savers for `SETTINGS_FORMS`.
 */

import { settings } from "#db/settings.ts";
import type {
  SettingsFormSaver,
  SettingsFormValues,
} from "#features/admin/settings/form-handler.ts";
import { validateEditableTemplate } from "#shared/editable-template.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import type { EmailContent } from "#templates/email/shared.ts";
import type { EmailTemplateType } from "#types";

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

export const emailTemplateSaver = (
  type: EmailTemplateType,
): SettingsFormSaver<
  SettingsFormValues<typeof SETTINGS_FORMS.emailTemplatesConfirmation>
> => ({
  save: async ({ subject, html, text }) => {
    await Promise.all([
      settings.update.email.template(type, "subject", subject),
      settings.update.email.template(type, "html", html),
      settings.update.email.template(type, "text", text),
    ]);
  },
  validate: validateTemplateFields,
});

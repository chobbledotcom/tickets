/**
 * Admin email settings routes - provider configuration and test send.
 * Owner-only access enforced via settingsFormRouteHandler / settingsPageRoute.
 */

import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  saveSecret,
  settingsFormRouteHandler,
  settingsPageRoute,
} from "#routes/admin/settings/helpers.ts";
import { getEmailConfig, sendTestEmail } from "#shared/email.ts";
import type { FormValues } from "#shared/forms/definition.ts";
import { ok } from "#shared/response.ts";
import { getEmailSettingsForm } from "#shared/settings/fields.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { parseEmail } from "#shared/validation/email.ts";

const EMAILS_PATH = settingsPagePath("emails");

/** Handle POST /admin/settings/email - owner only */
export const handleEmailPost = settingsFormRouteHandler<
  FormValues<typeof getEmailSettingsForm>
>({
  endpoint: "email",
  log: ({ emailProvider }) =>
    emailProvider === null
      ? t("success.email_provider_disabled")
      : t("success.email_settings_updated"),
  parse: (form) => getEmailSettingsForm().validate(form),
  save: async ({ emailProvider, emailApiKey, emailFromAddress }) => {
    if (emailProvider === null) {
      await settings.update.email.provider("");
      await settings.update.email.apiKey("");
      await settings.update.email.fromAddress("");
      return;
    }
    await settings.update.email.provider(emailProvider);
    await saveSecret(emailApiKey, settings.update.email.apiKey);
    if (emailFromAddress) {
      await settings.update.email.fromAddress(emailFromAddress);
    }
  },
});

/** Handle POST /admin/settings/email/test - send test email to business email */
export const handleEmailTestPost = settingsPageRoute("emails")(
  async (_form, errorPage) => {
    const config = await getEmailConfig();
    if (!config) {
      return errorPage(t("error.email_not_configured"), "settings-email");
    }
    const businessEmail = parseEmail(settings.businessEmail);
    if (!businessEmail) {
      return errorPage(t("error.no_business_email"), "settings-email-test");
    }
    const delivery = await sendTestEmail(config, businessEmail);
    if (delivery.delivered) {
      return ok(
        EMAILS_PATH,
        t("success.test_email_sent", { status: delivery.status }),
        { formId: "settings-email-test" },
      );
    }
    if (delivery.status === undefined) {
      return errorPage(
        t("error.test_email_no_response"),
        "settings-email-test",
      );
    }
    return errorPage(
      delivery.reason
        ? t("error.test_email_failed_reason", {
            reason: delivery.reason,
            status: delivery.status,
          })
        : t("error.test_email_failed", { status: delivery.status }),
      "settings-email-test",
    );
  },
);

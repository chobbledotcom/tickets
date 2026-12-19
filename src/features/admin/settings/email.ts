/**
 * Admin email settings routes - provider configuration and test send.
 */

import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import type {
  SettingsFormSaver,
  SettingsFormValues,
} from "#routes/admin/settings/form-handler.ts";
import {
  saveSecret,
  settingsEndpointOk,
  settingsPost,
} from "#routes/admin/settings/helpers.ts";
import { getEmailConfig, sendTestEmail } from "#shared/email.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { isValidEmail, parseEmail } from "#shared/validation/email.ts";

/** Save handler for POST /admin/settings/email — owner only. */
export const emailSaver: SettingsFormSaver<
  SettingsFormValues<typeof SETTINGS_FORMS.email>
> = {
  log: ({ emailProvider }) =>
    emailProvider === null
      ? t("success.email_provider_disabled")
      : t("success.email_settings_updated"),
  save: async ({ emailApiKey, emailFromAddress, emailProvider }) => {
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
  validate: ({ emailFromAddress, emailProvider }) =>
    emailProvider !== null &&
    emailFromAddress !== "" &&
    !isValidEmail(emailFromAddress)
      ? t("error.from_address_format")
      : null,
};

/** Handle POST /admin/settings/email/test - send test email to business email */
export const handleEmailTestPost = settingsPost({ endpoint: "emailTest" })(
  async (_form, errorPage) => {
    const config = await getEmailConfig();
    if (!config) {
      return errorPage(t("error.email_not_configured"), "settings-email");
    }
    const businessEmail = parseEmail(settings.businessEmail);
    if (!businessEmail) {
      return errorPage(t("error.no_business_email"));
    }
    const delivery = await sendTestEmail(config, businessEmail);
    if (delivery.delivered) {
      return settingsEndpointOk(
        "emailTest",
        t("success.test_email_sent", { status: delivery.status }),
      );
    }
    if (delivery.status === undefined) {
      return errorPage(t("error.test_email_no_response"));
    }
    return errorPage(
      delivery.reason
        ? t("error.test_email_failed_reason", {
            reason: delivery.reason,
            status: delivery.status,
          })
        : t("error.test_email_failed", { status: delivery.status }),
    );
  },
);

/**
 * Admin email settings routes - provider configuration and test send.
 * Owner-only access enforced via settingsHandler / settingsPageRoute.
 */

import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  saveSecret,
  settingsHandler,
  settingsPageRoute,
} from "#routes/admin/settings/helpers.ts";
import { isEmailProvider } from "#shared/email/providers.ts";
import { getEmailConfig, sendTestEmail } from "#shared/email.ts";
import {
  processSecretField,
  type SecretFieldResult,
} from "#shared/forms/secret.ts";
import { ok } from "#shared/response.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { isValidEmail, parseEmail } from "#shared/validation/email.ts";

const EMAILS_PATH = settingsPagePath("emails");

/** Handle POST /admin/settings/email - owner only */
type EmailFormData = {
  provider: string;
  apiKey: SecretFieldResult;
  fromAddress: string;
};

export const handleEmailPost = settingsHandler<EmailFormData>({
  endpoint: "email",
  extract: (form) => ({
    apiKey: processSecretField(form, "emailApiKey"),
    fromAddress: form.getString("emailFromAddress"),
    provider: form.getString("emailProvider"),
  }),
  log: ({ provider }) =>
    provider === ""
      ? t("success.email_provider_disabled")
      : t("success.email_settings_updated"),
  save: async ({ provider, apiKey, fromAddress }) => {
    if (provider === "") {
      await settings.update.email.provider("");
      await settings.update.email.apiKey("");
      await settings.update.email.fromAddress("");
      return;
    }
    await settings.update.email.provider(provider);
    await saveSecret(apiKey, settings.update.email.apiKey);
    if (fromAddress) await settings.update.email.fromAddress(fromAddress);
  },
  validate: ({ provider, fromAddress }) => {
    if (provider === "") return null;
    if (!isEmailProvider(provider)) return t("error.invalid_email_provider");
    if (fromAddress && !isValidEmail(fromAddress)) {
      return t("error.from_address_format");
    }
    return null;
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

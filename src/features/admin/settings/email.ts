/**
 * Admin email settings routes - provider configuration and test send.
 * Owner-only access enforced via settingsHandler / settingsPageRoute.
 */

import { settings } from "#db/settings.ts";
import {
  settingsHandler,
  settingsPageRoute,
} from "#features/admin/settings/helpers.ts";
import { t } from "#i18n";
import { isEmailProvider } from "#shared/email/providers.ts";
import { getEmailConfig, sendTestEmail } from "#shared/email.ts";
import { processSecretField } from "#shared/forms/secret.ts";
import { ok } from "#shared/response.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { isValidEmail, parseEmail } from "#shared/validation/email.ts";

const EMAILS_PATH = settingsPagePath("emails");

/** Handle POST /admin/settings/email - owner only */
type EmailFormData = {
  provider: string;
  apiKey: string;
  expectedVersion: number | null | undefined;
  fromAddress: string;
};

export const handleEmailPost = settingsHandler<EmailFormData>({
  endpoint: "email",
  extract: (form) => {
    const key = processSecretField(form, "emailApiKey");
    return {
      apiKey: key.action === "provided" ? key.value : "",
      expectedVersion: form.has("settingsVersion")
        ? form.getOptionalInt("settingsVersion")
        : undefined,
      fromAddress: form.getString("emailFromAddress"),
      provider: form.getString("emailProvider"),
    };
  },
  log: ({ provider }) =>
    provider === ""
      ? t("success.email_provider_disabled")
      : t("success.email_settings_updated"),
  save: async ({ provider, fromAddress, ...change }) => {
    if (provider !== "") {
      if (!isEmailProvider(provider)) return t("error.invalid_email_provider");
      if (fromAddress && !isValidEmail(fromAddress)) {
        return t("error.from_address_format");
      }
    }
    const result = await settings.update.email.connection({
      ...change,
      fromAddress,
      provider,
    });
    switch (result) {
      case "stale":
        return t("error.settings_changed");
      case "key-required":
        return t("error.email_provider_key_required");
      case "saved":
        return null;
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

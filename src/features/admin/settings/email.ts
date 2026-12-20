/**
 * Admin email settings routes - provider configuration and test send.
 * Only the owner can change the connection or send a test.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  settingsChanged,
  settingsPageRoute,
} from "#routes/admin/settings/helpers.ts";
import { OWNER_FORM } from "#routes/auth.ts";
import { errorRedirect } from "#routes/response.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import { getEmailConfig, sendTestEmail } from "#shared/email.ts";
import { ok } from "#shared/response.ts";
import { getEmailSettingsForm } from "#shared/settings/fields.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { reviewedSettings } from "#shared/settings/review.ts";
import { parseEmail } from "#shared/validation/email.ts";

const EMAILS_PATH = settingsPagePath("emails");

/** Handle POST /admin/settings/email - owner only */
const saveEmail = createAuthedFormRoute({
  auth: OWNER_FORM,
  errorRedirect: EMAILS_PATH,
  form: getEmailSettingsForm,
  formId: "settings-email",
  onValid: async ({ form, values }) => {
    const { emailProvider, emailApiKey, emailFromAddress } = values;
    if (form.getAll("emailProvider").length !== 1) {
      return errorRedirect(
        EMAILS_PATH,
        t("error.invalid_email_provider"),
        "settings-email",
      );
    }
    const result = await settings.update.email.connection(
      reviewedSettings(form),
      emailProvider === null
        ? null
        : {
            apiKey: emailApiKey.action === "provided" ? emailApiKey.value : "",
            fromAddress: form.has("emailFromAddress")
              ? emailFromAddress
              : undefined,
            provider: emailProvider,
          },
    );
    if (result === "changed")
      return settingsChanged(EMAILS_PATH, "settings-email");
    if (result === "key-required") {
      return errorRedirect(
        EMAILS_PATH,
        t("error.email_provider_key"),
        "settings-email",
      );
    }
    const message =
      emailProvider === null
        ? t("success.email_provider_disabled")
        : t("success.email_settings_updated");
    await logActivity(message);
    return ok(EMAILS_PATH, message, { formId: "settings-email" });
  },
});

export const handleEmailPost = (request: Request): Promise<Response> =>
  saveEmail(request, {});

/** Handle POST /admin/settings/email/test - send test email to business email */
export const handleEmailTestPost = settingsPageRoute("emails")(
  async (_form, errorPage) => {
    const config = await getEmailConfig();
    if (!config) {
      return errorPage(t("error.email_not_configured"), "settings-email", 503);
    }
    const businessEmail = parseEmail(settings.businessEmail);
    if (!businessEmail) {
      return errorPage(
        t("error.no_business_email"),
        "settings-email-test",
        409,
      );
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
        502,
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
      502,
    );
  },
);

/**
 * Admin SMS gateway settings route. Owner-only (enforced via settingsHandler).
 *
 * Saves the SMS Gate credentials and the end-to-end passphrase. Password and
 * passphrase are masked secrets: a submitted sentinel leaves the stored value
 * unchanged, an empty value clears it.
 */

import { settings } from "#db/settings.ts";
import {
  processSecretField,
  type SecretFieldResult,
  saveSecret,
  settingsHandler,
} from "#routes/admin/settings-helpers.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";
import { validateSafeServerFetchUrl } from "#shared/url-safety.ts";

type SmsGatewayFormData = {
  username: string;
  baseUrl: string;
  password: SecretFieldResult;
  passphrase: SecretFieldResult;
  webhookSecret: SecretFieldResult;
};

export const handleSmsGatewayPost = settingsHandler<SmsGatewayFormData>({
  advanced: true,
  extract: (form) => ({
    baseUrl: form.getString("smsGatewayBaseUrl").trim(),
    passphrase: processSecretField(form, "smsGatewayPassphrase"),
    password: processSecretField(form, "smsGatewayPassword"),
    username: form.getString("smsGatewayUsername").trim(),
    webhookSecret: processSecretField(form, "smsGatewayWebhookSecret"),
  }),
  formId: SETTINGS_FORMS.smsGateway.formId,
  label: "SMS gateway settings",
  save: async ({ username, baseUrl, password, passphrase, webhookSecret }) => {
    await settings.update.smsGatewayUsername(username);
    await settings.update.smsGatewayBaseUrl(baseUrl);
    const clearable = { clearable: true };
    await saveSecret(password, settings.update.smsGatewayPassword, clearable);
    await saveSecret(
      passphrase,
      settings.update.smsGatewayPassphrase,
      clearable,
    );
    await saveSecret(
      webhookSecret,
      settings.update.smsGatewayWebhookSecret,
      clearable,
    );
  },
  validate: ({ baseUrl, passphrase }) => {
    const baseUrlError = validateSafeServerFetchUrl(
      baseUrl,
      "Invalid server URL",
    );
    if (baseUrlError) return baseUrlError;
    if (
      passphrase.action === "provided" &&
      passphrase.value.length < SMS_PASSPHRASE_MIN_LENGTH
    ) {
      return `End-to-end passphrase must be at least ${SMS_PASSPHRASE_MIN_LENGTH} characters`;
    }
    return null;
  },
});

/**
 * The saver of the SMS gateway settings form.
 *
 * Saves the SMS Gate credentials and the end-to-end passphrase. Password and
 * passphrase are masked secrets: a submitted sentinel leaves the stored value
 * unchanged, an empty value clears it.
 */

import { settings } from "#db/settings.ts";
import type { SettingsFormSaver } from "#routes/admin/settings/form-handler.ts";
import { saveSecret } from "#routes/admin/settings/helpers.ts";
import type { SettingsFormValues } from "#shared/settings/definition-fields.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";
import { validateSafeServerFetchUrl } from "#shared/url-safety.ts";

export const smsGatewaySaver: SettingsFormSaver<
  SettingsFormValues<typeof SETTINGS_FORMS.smsGateway>
> = {
  save: async (values) => {
    await settings.update.smsGatewayUsername(values.smsGatewayUsername);
    await settings.update.smsGatewayBaseUrl(values.smsGatewayBaseUrl);
    const clearable = { clearable: true };
    await saveSecret(
      values.smsGatewayPassword,
      settings.update.smsGatewayPassword,
      clearable,
    );
    await saveSecret(
      values.smsGatewayPassphrase,
      settings.update.smsGatewayPassphrase,
      clearable,
    );
    await saveSecret(
      values.smsGatewayWebhookSecret,
      settings.update.smsGatewayWebhookSecret,
      clearable,
    );
  },
  validate: ({ smsGatewayBaseUrl, smsGatewayPassphrase }) => {
    const baseUrlError = validateSafeServerFetchUrl(
      smsGatewayBaseUrl,
      "Invalid server URL",
    );
    if (baseUrlError) return baseUrlError;
    if (
      smsGatewayPassphrase.action === "provided" &&
      smsGatewayPassphrase.value.length < SMS_PASSPHRASE_MIN_LENGTH
    ) {
      return `End-to-end passphrase must be at least ${SMS_PASSPHRASE_MIN_LENGTH} characters`;
    }
    return null;
  },
};

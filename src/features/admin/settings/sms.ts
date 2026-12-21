/**
 * The saver of the SMS gateway settings form.
 *
 * Saves the SMS Gate credentials and the end-to-end passphrase. Password and
 * passphrase are masked secrets: a submitted sentinel leaves the stored value
 * unchanged, an empty value clears it.
 */

import { settings } from "#db/settings.ts";
import type {
  SettingsFormSaver,
  SettingsFormValues,
} from "#routes/admin/settings/form-handler.ts";
import { saveSecret } from "#routes/admin/settings/helpers.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";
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
  validate: ({ smsGatewayBaseUrl }) =>
    validateSafeServerFetchUrl(smsGatewayBaseUrl, "Invalid server URL"),
};

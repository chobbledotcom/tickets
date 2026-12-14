/**
 * The saver of the address-lookup settings form.
 *
 * Saves the lookup provider choice and its API key. The key is a masked
 * secret: a submitted sentinel leaves the stored value unchanged, an empty
 * value clears it. Selecting a real provider requires a key (stored or
 * provided in the same submission). The search boxes can never appear with a
 * provider that has no credentials.
 */

import { settings } from "#db/settings.ts";
import type { SettingsFormSaver } from "#routes/admin/settings/form-handler.ts";
import { saveSecret } from "#routes/admin/settings/helpers.ts";
import type { SecretFieldResult } from "#shared/forms/secret.ts";
import type { SettingsFormValues } from "#shared/settings/definition-fields.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";

/** Does this submission leave no API key stored? */
const clearsStoredKey = (apiKey: SecretFieldResult): boolean =>
  apiKey.action === "cleared" ||
  (apiKey.action === "unchanged" && !settings.addressLookup.hasKey);

export const addressLookupSaver: SettingsFormSaver<
  SettingsFormValues<typeof SETTINGS_FORMS.addressLookup>
> = {
  save: async ({ addressLookupApiKey, addressLookupProvider }) => {
    await settings.update.addressLookup.provider(addressLookupProvider);
    await saveSecret(
      addressLookupApiKey,
      settings.update.addressLookup.apiKey,
      {
        clearable: true,
      },
    );
  },
  validate: ({ addressLookupApiKey, addressLookupProvider }) =>
    addressLookupProvider !== "none" && clearsStoredKey(addressLookupApiKey)
      ? "An API key is required to enable address lookup"
      : null,
};

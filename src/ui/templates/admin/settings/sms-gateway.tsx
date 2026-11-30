/**
 * SMS Gateway form for advanced settings.
 */

import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { settingsFormFieldAttributes } from "#shared/settings/forms.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";
import type { AdvancedSettingsSection } from "#templates/admin/settings-advanced.tsx";
import { MaskedInput } from "#templates/components/masked-input.tsx";
import { SettingsSection } from "#templates/components/settings-section.tsx";
import { TextField } from "#templates/components/text-field.tsx";

export const SmsGatewayForm: AdvancedSettingsSection = (s) => (
  <SettingsSection
    description={<Raw html={t("sms.settings.description")} />}
    endpoint="smsGateway"
    submitLabel={t("sms.settings.save")}
    title={t("sms.settings.title")}
  >
    <TextField
      label={t("sms.settings.username")}
      {...settingsFormFieldAttributes("smsGateway", "smsGatewayUsername")}
      placeholder={t("sms.settings.username_placeholder")}
      type="text"
      value={s.smsGatewayUsername}
    />
    <MaskedInput
      configured={s.smsGatewayPasswordConfigured}
      label={t("sms.settings.password")}
      {...settingsFormFieldAttributes("smsGateway", "smsGatewayPassword")}
      placeholder={t("sms.settings.password_placeholder")}
    />
    <label>
      {t("sms.settings.passphrase")}
      <input
        autocomplete="off"
        minlength={SMS_PASSPHRASE_MIN_LENGTH}
        {...settingsFormFieldAttributes("smsGateway", "smsGatewayPassphrase")}
        placeholder={t("sms.settings.passphrase_placeholder")}
        type="password"
        value={s.smsGatewayPassphraseConfigured ? MASK_SENTINEL : undefined}
      />
      <Raw html={t("sms.settings.passphrase_help")} />
    </label>
    <TextField
      label={t("sms.settings.base_url")}
      {...settingsFormFieldAttributes("smsGateway", "smsGatewayBaseUrl")}
      placeholder={t("sms.settings.base_url_placeholder")}
      type="url"
      value={s.smsGatewayBaseUrl}
    />
    <MaskedInput
      configured={s.smsGatewayWebhookConfigured}
      label={t("sms.settings.webhook_secret")}
      {...settingsFormFieldAttributes("smsGateway", "smsGatewayWebhookSecret")}
      placeholder={t("sms.settings.webhook_secret_placeholder")}
    />
    <Raw html={t("sms.settings.webhook_note")} />
  </SettingsSection>
);

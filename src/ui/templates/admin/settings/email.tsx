/**
 * Email Notifications form for the Emails settings page.
 */

import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { guideHref } from "#features/guide/footer.tsx";
import { t } from "#i18n";
import {
  EMAIL_PROVIDER_LABELS,
  EmailProviderSchema,
} from "#shared/email/providers.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import { settingsFormFieldAttributes } from "#shared/settings/forms.ts";
import type { AdvancedSettingsSection } from "#templates/admin/settings/advanced-state.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { SelectField } from "#templates/components/select-field.tsx";
import { SettingsSection } from "#templates/components/settings-section.tsx";
import { TextField } from "#templates/components/text-field.tsx";
import { picklistOptions } from "#templates/fields/picklist-options.ts";

const PROVIDER_OPTIONS = picklistOptions(
  EmailProviderSchema,
  (provider) => EMAIL_PROVIDER_LABELS[provider],
);

export const EmailNotificationsForm: AdvancedSettingsSection = (s) => (
  <>
    <SettingsSection
      description={
        <p>
          {t("settings.advanced.email_notifications_hint")}{" "}
          <a href={guideHref("email")}>{t("settings.advanced.setup_guide")}</a>.
        </p>
      }
      endpoint="email"
      submitLabel={t("settings.advanced.save_email_settings")}
      title={t("settings.advanced.email_notifications")}
    >
      <label data-sender-error={t("fields.validation.email")}>
        {t("settings.advanced.email_provider")}
        <SelectField
          name="emailProvider"
          options={[
            {
              label: s.hostEmailLabel || t("settings.advanced.email_none"),
              value: "",
            },
            ...PROVIDER_OPTIONS,
          ]}
          value={s.emailProvider}
        />
      </label>
      <TextField
        label={t("settings.advanced.api_key")}
        {...settingsFormFieldAttributes("email", "emailApiKey")}
        placeholder={t("settings.advanced.api_key_placeholder")}
        type="password"
        value={s.emailApiKeyConfigured ? MASK_SENTINEL : undefined}
      />
      {/* A format check in the browser can block a disconnect. */}
      <TextField
        autocomplete="email"
        inputmode="email"
        label={t("settings.advanced.from_address")}
        {...settingsFormFieldAttributes("email", "emailFromAddress")}
        placeholder={s.businessEmail || "tickets@yourdomain.com"}
        type="text"
        value={s.emailFromAddress}
      />
    </SettingsSection>
    {s.emailProvider && (
      <AdminSaveForm
        layout="inline"
        {...settingsFormTarget("emailTest")}
        submitClass="secondary"
        submitIcon="arrow-right"
        submitLabel={t("settings.advanced.send_test_email")}
      />
    )}
  </>
);

// effects: pure
import { t } from "#i18n";
import { savedFormValue } from "#shared/forms/saved-data.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import type { SettingsPageState } from "#templates/admin/settings/state.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { RadioOption } from "#templates/components/radio-option.tsx";

export const ExistingPaymentProviderForm = (
  s: SettingsPageState,
): JSX.Element | null =>
  s.paymentProviderRecoveryChoices.length > 0 ? (
    <AdminSaveForm
      legend={t("settings.payment_recovery_heading")}
      {...settingsFormTarget("paymentProviderRecovery")}
      submitLabel={t("settings.payment_recovery_save")}
    >
      <p>{t("settings.payment_recovery_hint")}</p>
      <div class="radios">
        {s.paymentProviderRecoveryChoices.map((provider) => (
          <RadioOption
            checked={savedFormValue("existingPaymentProvider") === provider}
            name="existingPaymentProvider"
            required
            value={provider}
          >
            {PAYMENT_PROVIDERS[provider].label}
          </RadioOption>
        ))}
      </div>
    </AdminSaveForm>
  ) : null;

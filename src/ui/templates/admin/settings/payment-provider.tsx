// effects: pure
import { t } from "#i18n";
import { savedFormValue } from "#shared/forms/saved-data.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import type { SettingsPageState } from "#templates/admin/settings.tsx";
import { ProseIntro } from "#templates/components/prose-intro.tsx";
import { RadioOption } from "#templates/components/radio-option.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";

export const ExistingPaymentProviderForm = (
  s: SettingsPageState,
): JSX.Element | null =>
  s.paymentProviderRecoveryChoices.length > 0 ? (
    <SaveForm
      {...settingsFormTarget("paymentProviderRecovery")}
      submitLabel={t("settings.payment_recovery_save")}
    >
      <ProseIntro
        heading={t("settings.payment_recovery_heading")}
        intro={t("settings.payment_recovery_hint")}
      />
      <fieldset class="radios">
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
      </fieldset>
    </SaveForm>
  ) : null;

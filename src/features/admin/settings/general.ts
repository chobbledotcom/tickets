/**
 * Admin "general" settings routes that no form definition declares: the
 * payment provider choice, its recovery, and the database reset. Owner-only
 * access enforced via the settings-helpers route wrappers.
 */

import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  deleteStorageAndResetDatabase,
  demoResetForm,
} from "#routes/admin/settings/database-reset.ts";
import type {
  SettingsFormSaver,
  SettingsFormValues,
} from "#routes/admin/settings/form-handler.ts";
import {
  settingsHandler,
  settingsPost,
} from "#routes/admin/settings/helpers.ts";
import { clearSessionCookie } from "#shared/cookies.ts";
import { existingPaymentProviderState } from "#shared/existing-payment-provider.ts";
import {
  PAYMENT_PROVIDERS,
  providerCurrencyBlock,
} from "#shared/payment-providers.ts";
import { ok } from "#shared/response.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { isPaymentProvider, type PaymentProviderType } from "#types";

/** Save handler for POST /admin/settings/payment-provider — owner only. */
export const paymentProviderSaver: SettingsFormSaver<
  SettingsFormValues<typeof SETTINGS_FORMS.paymentProvider>
> = {
  log: ({ paymentProvider }) =>
    paymentProvider === "none"
      ? t("success.payment_provider_disabled")
      : `Payment provider set to ${paymentProvider}`,
  save: ({ paymentProvider }) =>
    paymentProvider === "none"
      ? settings.update.setPaymentProviderNone()
      : settings.update.paymentProvider(paymentProvider),
  taskName: "payment-provider",
  validate: ({ paymentProvider }) => {
    if (paymentProvider === "none") return null;
    if (existingPaymentProviderState().recoveryChoices.length > 0) {
      return t("error.payment_provider_activation_requires_recovery");
    }
    // The page switches this off already. Refuse it here too.
    return providerCurrencyBlock(paymentProvider, settings.currency);
  },
};

/** Record the provider for old payments without turning new sales on. */
export const handlePaymentProviderRecoveryPost: RequestRoute = settingsHandler({
  endpoint: "paymentProviderRecovery",
  extract: (form) => form.getString("existingPaymentProvider"),
  log: (provider) =>
    t("success.existing_payment_provider_set", {
      provider: PAYMENT_PROVIDERS[provider as PaymentProviderType].label,
    }),
  save: (provider) =>
    settings.update.recoverPaymentProvider(provider as PaymentProviderType),
  taskName: "payment-provider",
  validate: (provider) => {
    if (settings.paymentProvider) {
      return t("error.payment_provider_recovery_unavailable");
    }
    if (
      !isPaymentProvider(provider) ||
      !existingPaymentProviderState().recoveryChoices.includes(provider)
    ) {
      return t("error.invalid_existing_payment_provider");
    }
    return null;
  },
});

/**
 * Handle POST /admin/settings/reset-database - owner only
 */
export const handleResetDatabasePost = settingsPost({
  endpoint: "resetDatabase",
})(async (form, errorPage) => {
  const phraseResult = demoResetForm.validate(form);
  if (!phraseResult.valid) {
    return errorPage(phraseResult.error);
  }

  // No activity-log line: the reset drops the table the line writes to.
  await deleteStorageAndResetDatabase();

  // Redirect to setup page since the database is now empty
  return ok("/setup/", t("success.database_reset"), {
    cookie: clearSessionCookie(),
  });
});

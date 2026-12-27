/**
 * Admin "general" settings routes that no form definition declares: the
 * payment provider choice, its recovery, and the database reset. Owner-only
 * access enforced via the settings-helpers route wrappers.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import {
  deleteStorageAndResetDatabase,
  getResetDatabaseForm,
} from "#features/admin/settings/database-reset.ts";
import type {
  SettingsFormSaver,
  SettingsFormValues,
} from "#features/admin/settings/form-handler.ts";
import {
  formTask,
  settingsPageRoute,
} from "#features/admin/settings/helpers.ts";
import { redirect } from "#features/response.ts";
import { t } from "#i18n";
import { clearSessionCookie } from "#shared/cookies.ts";
import { existingPaymentProviderState } from "#shared/existing-payment-provider.ts";
import {
  PAYMENT_PROVIDERS,
  providerCurrencyBlock,
} from "#shared/payment-providers.ts";
import { ok } from "#shared/response.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { isPaymentProvider } from "#types";

const PAYMENT_PATH = settingsPagePath("payment");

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
export const handlePaymentProviderRecoveryPost: RequestRoute =
  settingsPageRoute("payment")(async (form, errorPage) => {
    const formId = "settings-payment-provider-recovery";
    const provider = form.getString("existingPaymentProvider");
    if (settings.paymentProvider) {
      return errorPage(
        t("error.payment_provider_recovery_unavailable"),
        formId,
      );
    }
    if (
      !isPaymentProvider(provider) ||
      !existingPaymentProviderState().recoveryChoices.includes(provider)
    ) {
      return errorPage(t("error.invalid_existing_payment_provider"), formId);
    }
    const task = await formTask("payment-provider", form, async () => {
      await settings.update.recoverPaymentProvider(provider);
      const message = t("success.existing_payment_provider_set", {
        provider: PAYMENT_PROVIDERS[provider].label,
      });
      await logActivity(message);
      return redirect(PAYMENT_PATH, message, true, { formId });
    });
    if (!task.ok) return errorPage(task.error, formId);
    return task.value;
  });

/**
 * Handle POST /admin/settings/reset-database - owner only
 */
export const handleResetDatabasePost = settingsPageRoute("advanced")(
  async (form, errorPage) => {
    const phraseResult = getResetDatabaseForm().validate(form);
    if (!phraseResult.valid) {
      return errorPage(phraseResult.error, "settings-reset-database");
    }

    // No activity-log line: the reset drops the table the line writes to.
    await deleteStorageAndResetDatabase();

    // Redirect to setup page since the database is now empty
    return ok("/setup/", t("success.database_reset"), {
      cookie: clearSessionCookie(),
    });
  },
);

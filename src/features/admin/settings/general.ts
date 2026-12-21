/**
 * Admin "general" settings routes that no form definition declares: the
 * payment provider choice, its recovery, and the database reset. Owner-only
 * access enforced via the settings-helpers route wrappers.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  deleteStorageAndResetDatabase,
  getResetDatabaseForm,
} from "#routes/admin/settings/database-reset.ts";
import {
  formTask,
  settingsHandler,
  settingsPageRoute,
} from "#routes/admin/settings/helpers.ts";
import { redirect } from "#routes/response.ts";
import { clearSessionCookie } from "#shared/cookies.ts";
import { existingPaymentProviderState } from "#shared/existing-payment-provider.ts";
import {
  PAYMENT_PROVIDERS,
  providerCurrencyBlock,
} from "#shared/payment-providers.ts";
import { ok } from "#shared/response.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { isPaymentProvider, type PaymentProviderType } from "#types";

const PAYMENT_PATH = settingsPagePath("payment");

/**
 * Handle POST /admin/settings/payment-provider - owner only
 */
export const handlePaymentProviderPost = settingsHandler({
  endpoint: "paymentProvider",
  extract: (form) => form.getString("paymentProvider"),
  log: (v) =>
    v === "none"
      ? t("success.payment_provider_disabled")
      : `Payment provider set to ${v}`,
  save: async (v) => {
    if (v === "none") await settings.update.setPaymentProviderNone();
    else if (existingPaymentProviderState().recoveryChoices.length > 0) {
      return {
        error: t("error.payment_provider_activation_requires_recovery"),
        status: 409,
      };
    } else await settings.update.paymentProvider(v as PaymentProviderType);
    return null;
  },
  taskName: "payment-provider",
  validate: (v) => {
    if (v === "none") return null;
    if (!isPaymentProvider(v)) return t("error.invalid_payment_provider");
    // The page switches this off already. Refuse it here too.
    return providerCurrencyBlock(v, settings.currency);
  },
});

/** Record the provider for old payments without turning new sales on. */
export const handlePaymentProviderRecoveryPost: RequestRoute =
  settingsPageRoute("payment")(async (form, errorPage) => {
    const formId = "settings-payment-provider-recovery";
    const provider = form.getString("existingPaymentProvider");
    if (settings.paymentProvider) {
      return errorPage(
        t("error.payment_provider_recovery_unavailable"),
        formId,
        409,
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
    if (!task.ok) return errorPage(task.error, formId, 409);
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

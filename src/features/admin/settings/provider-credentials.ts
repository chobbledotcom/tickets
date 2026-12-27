/**
 * Payment-provider credential routes — the `{ save, test }` route pair
 * behind the Stripe/Square/SumUp settings forms.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import {
  formTask,
  settingsPageRoute,
  testRoute,
  withSettingsFields,
} from "#features/admin/settings/helpers.ts";
import { redirect } from "#features/response.ts";
import { t } from "#i18n";
import { isDemoMode } from "#shared/demo/mode.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  processSecretField,
  type SecretFieldResult,
} from "#shared/forms/secret.ts";
import { paymentProviderHasCredentials } from "#shared/payment-provider-status.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import { settingsFormId } from "#shared/settings/endpoints.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import type { PaymentProviderType } from "#types";

const PAYMENT_PATH = settingsPagePath("payment");

/**
 * Config for a payment provider's credential-save route. It collapses the
 * shape shared by Stripe/Square/SumUp. The steps: extract a masked secret
 * (plus optional text fields), validate, require a secret unless one is
 * already stored, persist credentials, and select the provider. A sibling
 * test route follows.
 */
type ProviderCredentialsConfig<T> = {
  /** Provider selected on a successful save. */
  provider: PaymentProviderType;
  logMessage: string;
  /** Flash for a secret-only provider (no extra fields) when the submission
   * carries no new secret — a genuine no-op. Set only by such providers.
   * Providers with extra fields always persist and never go "unchanged". */
  unchangedKey?: string;
  /** Extract the non-secret fields (location, merchant code, …). */
  extraFields?: (form: FormParams) => T;
  /** Provider-specific field and format checks.
   * Receives the extra fields and the classified secret. */
  validate: (fields: T, secret: SecretFieldResult) => string | null;
  /** Persist a newly provided secret and run any provider setup it needs.
   * Return an error string when the form must show an expected setup failure.
   * Thrown failures propagate. */
  saveSecret: (
    value: string,
    activateFromMissing: boolean,
  ) => Promise<string | null> | Promise<void>;
  /** Persist the non-secret fields (called on every successful save). */
  saveFields?: (fields: T) => Promise<void> | void;
  /** Connection-test function behind the sibling `/test` route. */
  testFn: () => Promise<unknown>;
};

/** Persist a validated submission without switching sales back on. */
const persistProviderCredentials = async <T>(
  cfg: ProviderCredentialsConfig<T>,
  fields: T,
  secret: SecretFieldResult,
  activateFromMissing: boolean,
): Promise<string | null> => {
  if (secret.action === "provided") {
    const error = await cfg.saveSecret(secret.value, activateFromMissing);
    if (error) return error;
  }
  if (cfg.saveFields) await cfg.saveFields(fields);
  await settings.update.paymentProviderAfterCredentialSave(
    cfg.provider,
    activateFromMissing,
  );
  return null;
};

/**
 * Build the `{ save, test }` route pair for a payment provider's credentials.
 * Stripe includes webhook provisioning in its secret save. The rest differ
 * only in their fields, validation, and persistence.
 */
export const defineProviderCredentialsRoute = <T>(
  cfg: ProviderCredentialsConfig<T>,
): {
  save: (request: Request) => Promise<Response>;
  test: (request: Request) => Promise<Response>;
} => {
  const formId = settingsFormId(cfg.provider);
  const provider = PAYMENT_PROVIDERS[cfg.provider];
  const credentialError = (
    fields: T,
    secret: SecretFieldResult,
    missing: boolean,
  ): string | null => {
    if (isDemoMode()) {
      return t("error.provider_demo_mode", { provider: provider.label });
    }
    const invalid = cfg.validate(fields, secret);
    if (invalid) return invalid;
    return secret.action === "cleared" && missing
      ? t(provider.credentialRequiredKey)
      : null;
  };
  const save = settingsPageRoute("payment")(
    withSettingsFields(cfg.provider, async (form, errorPage) => {
      const activateFromMissing = !paymentProviderHasCredentials(cfg.provider);
      const secret = processSecretField(form, provider.secretField);
      // A provider without extra fields carries no fields: it declares
      // `T = undefined` (see stripeRoutes), so the assertion is exact there.
      const fields = cfg.extraFields ? cfg.extraFields(form) : (undefined as T);

      const settingsFlash = (key: string): Response =>
        redirect(PAYMENT_PATH, t(key, { provider: provider.label }), true, {
          formId,
        });

      const invalid = credentialError(fields, secret, activateFromMissing);
      if (invalid) return errorPage(invalid, formId);

      // A secret-only provider with no new secret is a genuine no-op.
      if (cfg.unchangedKey && secret.action !== "provided") {
        return settingsFlash(cfg.unchangedKey);
      }

      const task = await formTask(
        `payment-provider-${cfg.provider}`,
        form,
        async () => {
          const saveError = await persistProviderCredentials(
            cfg,
            fields,
            secret,
            activateFromMissing,
          );
          if (saveError) return errorPage(saveError, formId);
          await logActivity(cfg.logMessage);
          return settingsFlash(provider.credentialsSavedKey);
        },
      );
      return task.ok ? task.value : errorPage(task.error, formId);
    }),
  );

  return { save, test: testRoute(cfg.testFn) };
};

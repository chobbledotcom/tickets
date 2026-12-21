/**
 * Admin Square settings routes - credentials, webhook signature key and
 * connection test. Owner-only access enforced via
 * defineProviderCredentialsRoute / settingsSecret.
 */

import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { squareConnectionAnswer } from "#routes/admin/settings/connection-lines.ts";
import { settingsSecret } from "#routes/admin/settings/helpers.ts";
import { defineProviderCredentialsRoute } from "#routes/admin/settings/provider-credentials.ts";
import { isDemoMode } from "#shared/demo/mode.ts";
import { squareApi } from "#shared/square/api.ts";
import {
  squareFields,
  validateSquareAccessToken,
  validateSquareLocationId,
  validateSquareWebhookSignatureKey,
} from "#shared/square-validation.ts";

export const squareRoutes = defineProviderCredentialsRoute({
  extraFields: squareFields,
  logMessage: "Square credentials updated",
  provider: "square",
  saveFields: async ({ locationId, sandbox }) => {
    await settings.update.square.locationId(locationId);
    await settings.update.square.sandbox(sandbox);
  },
  saveSecret: (value) => settings.update.square.accessToken(value),
  secretRequiredError: t("error.square_token_required"),
  successMessage: "Square credentials updated",
  // A lambda, not the member itself: the config is built once at module
  // load, and resolving the member per call keeps test stubs live.
  testFn: async () =>
    squareConnectionAnswer(await squareApi.testSquareConnection()),
  validate: ({ locationId, sandbox }, secret) => {
    if (isDemoMode()) return t("error.square_demo_mode");
    if (!locationId) return t("error.square_location_required");
    const locationError = validateSquareLocationId(locationId);
    if (locationError) return locationError;
    if (secret.action === "provided") {
      return validateSquareAccessToken(secret.value);
    }
    if (!settings.square.hasToken) return t("error.square_token_required");
    return sandbox === settings.square.sandbox
      ? null
      : t("error.square_mode_token");
  },
});

/**
 * Handle POST /admin/settings/square-webhook - owner only
 */
export const handleAdminSquareWebhookPost = settingsSecret({
  endpoint: "squareWebhook",
  field: "squareWebhookSignatureKey",
  label: "Square webhook signature key",
  save: (v) => settings.update.square.webhookSignatureKey(v),
  validate: validateSquareWebhookSignatureKey,
});

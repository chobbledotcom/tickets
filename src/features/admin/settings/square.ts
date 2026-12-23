/**
 * Admin Square settings routes - credentials, webhook signature key and
 * connection test. Owner-only access enforced via
 * defineProviderCredentialsRoute / settingsSecret.
 */

import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  connectionTest,
  squareConnectionAnswer,
} from "#routes/admin/settings/connection-lines.ts";
import { settingsSecret } from "#routes/admin/settings/helpers.ts";
import { defineProviderCredentialsRoute } from "#routes/admin/settings/provider-credentials.ts";
import { squareApi } from "#shared/square/api.ts";
import {
  validateSquareAccessToken,
  validateSquareLocationId,
  validateSquareWebhookSignatureKey,
} from "#shared/square-validation.ts";

type SquareFields = {
  locationId: string;
  sandbox: boolean;
};

export const squareRoutes = defineProviderCredentialsRoute<SquareFields>({
  extraFields: (form) => ({
    locationId: form.getString("squareLocationId"),
    sandbox: form.get("squareSandbox") === "on",
  }),
  logMessage: "Square credentials updated",
  provider: "square",
  saveFields: async ({ locationId, sandbox }) => {
    await settings.update.square.locationId(locationId);
    await settings.update.square.sandbox(sandbox);
  },
  saveSecret: settings.update.square.accessToken,
  testFn: connectionTest(
    () => squareApi.testSquareConnection(),
    squareConnectionAnswer,
  ),
  validate: ({ locationId, sandbox }, secret) => {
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

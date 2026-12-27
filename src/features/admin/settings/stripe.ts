/**
 * Admin Stripe settings routes - credential configuration, webhook setup and
 * connection test. Owner-only access enforced via defineProviderCredentialsRoute.
 */

import { settings } from "#db/settings.ts";
import {
  connectionTest,
  stripeConnectionAnswer,
} from "#features/admin/settings/connection-lines.ts";
import { defineProviderCredentialsRoute } from "#features/admin/settings/provider-credentials.ts";
import { t } from "#i18n";
import { getPaymentWebhookUrl } from "#shared/payment-webhook-url.ts";
import { detectStripeKeyMode, stripeApi } from "#shared/stripe.ts";

export const stripeRoutes = defineProviderCredentialsRoute<undefined>({
  logMessage: "Stripe key configured",
  provider: "stripe",
  saveSecret: async (value) => {
    const webhookUrl = getPaymentWebhookUrl();
    const previousSecretKey = settings.stripe.secretKey;
    const previousEndpointId = settings.stripe.webhookEndpointId;
    const keyChanged = previousSecretKey !== value;
    // Always pass the recorded endpoint id. If the new key is on the same
    // Stripe account, setup's limit-retry path keeps it live until the new
    // endpoint is created and saved. The cleanup calls below remove it once
    // the replacement is in place. Passing undefined on a key rotation lets
    // the retry delete the live webhook before a replacement exists.
    const result = await stripeApi.setupWebhookEndpoint(
      value,
      webhookUrl,
      previousEndpointId,
    );
    if (!result.success) {
      return t("error.stripe_webhook_setup", { error: result.error });
    }
    await settings.update.stripe.configure({
      secretKey: value,
      webhookEndpointId: result.endpointId,
      webhookSecret: result.secret,
    });
    // Cleanup can fail after the replacement is safely stored. Surface it so
    // stale provider state remains visible.
    if (keyChanged && previousSecretKey && previousEndpointId) {
      await stripeApi.cleanupOldWebhookEndpoints(
        previousSecretKey,
        null,
        null,
        [previousEndpointId],
      );
    }
    await stripeApi.cleanupOldWebhookEndpoints(
      value,
      webhookUrl,
      result.endpointId,
      !keyChanged && previousEndpointId ? [previousEndpointId] : [],
    );
    return null;
  },
  testFn: connectionTest(
    () => stripeApi.testStripeConnection(),
    stripeConnectionAnswer,
  ),
  unchangedKey: "success.stripe_unchanged",
  validate: (_fields, secret) => {
    if (secret.action === "provided" && !detectStripeKeyMode(secret.value)) {
      return t("error.stripe_key_format");
    }
    return null;
  },
});

import { settingsRead } from "#db/settings/read.ts";
import { collectPages } from "#fp";
import {
  type CredentialCheck,
  refusedCredential,
} from "#shared/credential-check.ts";
import { errorMessage } from "#shared/error-message.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { getPaymentWebhookUrl } from "#shared/payment-webhook-url.ts";
import type { SetupWebhookEndpoint } from "#shared/payments.ts";
import {
  STRIPE_CHECKOUT_EVENTS,
  SUBSCRIPTION_WEBHOOK_EVENTS,
} from "#shared/stripe/webhook-events.ts";
import type { StripeClient } from "./client.ts";
import { STRIPE_API_VERSION } from "./request.ts";
import { sanitizeStripeError, stripeClientRuntime } from "./runtime.ts";
import type {
  StripeCreatedWebhookEndpoint,
  StripeWebhookEndpoint,
  StripeWebhookEndpointList,
} from "./schemas.ts";

const nextPageCursor = (page: StripeWebhookEndpointList): string => {
  const lastEndpoint = page.data.at(-1);
  if (lastEndpoint === undefined) {
    throw new Error(
      "Stripe reported more webhook endpoints but returned an empty page",
    );
  }
  return lastEndpoint.id;
};

// Follows Stripe's list cursor so endpoints beyond the first page are seen.
const fetchWebhookEndpoints = (
  client: StripeClient,
): Promise<StripeWebhookEndpoint[]> =>
  collectPages<string | undefined, StripeWebhookEndpoint>(
    undefined,
    async (cursor) => {
      const page = await client.webhookEndpoints.list(cursor);
      return {
        items: page.data,
        next: page.has_more ? nextPageCursor(page) : null,
      };
    },
  );

const listStaleEndpointIds = async (
  client: StripeClient,
  webhookUrl: string,
  keepEndpointId: string | null | undefined,
): Promise<string[]> =>
  (await fetchWebhookEndpoints(client))
    .filter((endpoint) => endpoint.url === webhookUrl)
    .map((endpoint) => endpoint.id)
    .filter((id) => id !== keepEndpointId);

const deleteWebhookEndpoints = async (
  client: StripeClient,
  ids: readonly string[],
): Promise<void> => {
  for (const id of ids) await client.webhookEndpoints.del(id);
};

/** Every delivery the site acts on: the completed checkouts that book a
 * ticket, and each subscription report that records money and status. */
const ENABLED_EVENTS = [
  ...STRIPE_CHECKOUT_EVENTS,
  ...SUBSCRIPTION_WEBHOOK_EVENTS,
] as const;

const createPaymentWebhook = (
  client: StripeClient,
  webhookUrl: string,
): Promise<StripeCreatedWebhookEndpoint> =>
  client.webhookEndpoints.create({
    api_version: STRIPE_API_VERSION,
    enabled_events: ENABLED_EVENTS,
    url: webhookUrl,
  });

const isEndpointLimitError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return (
    message.includes("webhook") &&
    (message.includes("limit") || message.includes("maximum"))
  );
};

/** Create a webhook endpoint, removing stale endpoints for this URL on limit errors. */
const createOrRetryPaymentWebhook = async (
  client: StripeClient,
  webhookUrl: string,
  existingEndpointId: string | null | undefined,
): Promise<StripeCreatedWebhookEndpoint> => {
  try {
    return await createPaymentWebhook(client, webhookUrl);
  } catch (error) {
    if (!isEndpointLimitError(error)) throw error;
    const staleIds = await listStaleEndpointIds(
      client,
      webhookUrl,
      existingEndpointId,
    );
    if (staleIds.length === 0) throw error;
    await deleteWebhookEndpoints(client, staleIds);
    return await createPaymentWebhook(client, webhookUrl);
  }
};

export const setupWebhookEndpoint: SetupWebhookEndpoint = async (
  secretKey,
  webhookUrl,
  existingEndpointId,
) => {
  try {
    const client = stripeClientRuntime.create(secretKey);
    const endpoint = await createOrRetryPaymentWebhook(
      client,
      webhookUrl,
      existingEndpointId,
    );
    return {
      endpointId: endpoint.id,
      secret: endpoint.secret,
      success: true,
    };
  } catch (error) {
    logError({
      code: ErrorCode.STRIPE_WEBHOOK_SETUP,
      detail: sanitizeStripeError(error),
    });
    return { error: errorMessage(error), success: false };
  }
};

export const cleanupOldWebhookEndpoints = async (
  secretKey: string,
  webhookUrl: string | null,
  keepEndpointId: string | null,
  alsoDeleteIds: readonly string[] = [],
): Promise<void> => {
  const client = stripeClientRuntime.create(secretKey, 0);
  const staleIds = webhookUrl
    ? await listStaleEndpointIds(client, webhookUrl, keepEndpointId)
    : [];
  const allIds = [...new Set([...staleIds, ...alsoDeleteIds])].filter(
    (id) => id !== keepEndpointId,
  );
  await deleteWebhookEndpoints(client, allIds);
};

export type WebhookEndpointStatus = {
  endpointId: string;
  url: string;
  status: string;
  enabledEvents: string[];
};

export type StripeConnectionTestResult = {
  ok: boolean;
  apiKey: CredentialCheck;
  webhooks: WebhookEndpointStatus[];
  ownEndpointId?: string | null;
  webhookError?: string;
};

/** An endpoint this site made listens for every delivery the site acts on. An
 * endpoint that lacks one leaves work for the scheduled check, so the test
 * names it unhealthy and the operator saves the key again. */
const isHealthyOwnEndpoint = (
  endpoint: StripeWebhookEndpoint,
  ownEndpointId: string,
  webhookUrl: string,
): boolean =>
  endpoint.id === ownEndpointId &&
  endpoint.status === "enabled" &&
  endpoint.url === webhookUrl &&
  ENABLED_EVENTS.every((event) => endpoint.enabled_events.includes(event));

/** Failed Stripe connection result before webhook checks run. */
const failedStripeConnection = (
  apiKey: CredentialCheck,
): StripeConnectionTestResult => ({
  apiKey,
  ok: false,
  webhooks: [],
});

/** Verify a configured Stripe client's key and inspect its webhook endpoints. */
const verifyStripeWebhooks = async (
  client: StripeClient,
  apiKey: CredentialCheck,
): Promise<StripeConnectionTestResult> => {
  const ownEndpointId = settingsRead.stripe.webhookEndpointId;
  try {
    const endpoints = await fetchWebhookEndpoints(client);
    const webhookUrl = getPaymentWebhookUrl();
    return {
      apiKey,
      ok: endpoints.some((endpoint) =>
        isHealthyOwnEndpoint(endpoint, ownEndpointId, webhookUrl),
      ),
      ownEndpointId,
      webhooks: endpoints.map((endpoint) => ({
        enabledEvents: endpoint.enabled_events,
        endpointId: endpoint.id,
        status: endpoint.status,
        url: endpoint.url,
      })),
    };
  } catch (error) {
    return {
      apiKey,
      ok: false,
      ownEndpointId,
      webhookError: errorMessage(error),
      webhooks: [],
    };
  }
};

export const testStripeConnection =
  async (): Promise<StripeConnectionTestResult> => {
    const client = await stripeClientRuntime.get();
    if (!client) {
      return failedStripeConnection({
        error: "No Stripe secret key configured",
        valid: false,
      });
    }
    try {
      const balance = await client.balance.retrieve();
      return await verifyStripeWebhooks(client, {
        mode: balance.livemode ? "live" : "test",
        valid: true,
      });
    } catch (error) {
      return failedStripeConnection(refusedCredential(error));
    }
  };

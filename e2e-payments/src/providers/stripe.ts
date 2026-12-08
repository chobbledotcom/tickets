import type { BrowserSession } from "#e2e/browser.ts";
import { catalogWords } from "#e2e/catalog-words.ts";
import { log } from "#e2e/log.ts";
import { STRIPE_API_VERSION } from "#shared/stripe/request.ts";
import { clickFirst, fillCard, uncheckFirst } from "./card.ts";
import {
  awaitReturnToApp,
  configureProvider,
  hostedCheckout,
  providerFetch,
  refundObservationVia,
  requiredField,
  saveCredentials,
  testProviderConnection,
} from "./shared.ts";
import type { PaidSandboxCheckout, PaymentProvider } from "./types.ts";

/** A Stripe REST call (form-encoded GET/DELETE with the test-mode key). */
const stripeApi = <T>(
  secretKey: string,
  path: string,
  method?: string,
): Promise<T> =>
  providerFetch("stripe", `https://api.stripe.com${path}`, {
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Stripe-Version": STRIPE_API_VERSION,
    },
    ...(method === undefined ? {} : { method }),
  }) as Promise<T>;

/** Ask the owner's "Test Connection" button about Stripe. Beyond the key, it
 * proves the rotation left exactly one of our webhook endpoints behind. Every
 * required line derives from the message keys the page renders. */
const testStripeConnection = async (session: BrowserSession): Promise<void> => {
  const webhookUrl = `${session.baseUrl}/payment/webhook`;
  const apiKeyLabel = await catalogWords(
    "settings",
    "settings.connection.label_api_key",
  );
  await testProviderConnection(session, "stripe", {
    alsoWrong: (text) => {
      const endpoints = text.split(webhookUrl).length - 1;
      return endpoints === 1 ? null : `current endpoint count: ${endpoints}`;
    },
    passed: "Stripe connection, webhook listing, and endpoint rotation passed",
    require: [
      await catalogWords("settings", "settings.connection.valid", {
        label: apiKeyLabel,
        mode: "test",
      }),
      `${webhookUrl} ${await catalogWords(
        "settings",
        "settings.connection.own_endpoint",
      )}`,
      await catalogWords("settings", "settings.connection.events", {
        events: "checkout.session.completed",
      }),
    ],
  });
};

/** The checkout session id embedded in the hosted page's URL (cs_test_…). */
const sessionFromUrl = (url: string): string => {
  const match = url.match(/(cs_test_|cs_live_)[A-Za-z0-9]+/);
  const id = match?.[0];
  if (!id) {
    throw new Error(
      `the Stripe Checkout page URL carries no checkout session id: ${url}`,
    );
  }
  return id;
};

/** The Stripe Checkout Session shape the harness reads back after payment. */
type StripeCheckoutSessionResponse = {
  invoice?: string | null;
  mode?: string;
  payment_intent?: string | null;
  subscription?: string | null;
};

/** The expanded Invoice payments shape Stripe returns on subscription mode. */
type StripeInvoicePaymentsResponse = {
  payments?: {
    data?: {
      payment?: { payment_intent?: string | null; type?: string };
      status?: string;
    }[];
  };
};

/** The Stripe Subscription shape read for live assertions and cleanup. */
type StripeSubscriptionResponse = {
  id?: string;
  items?: {
    data?: {
      price?: { recurring?: { interval?: string }; unit_amount?: number };
      quantity?: number;
    }[];
  };
  status?: string;
  trial_end?: number | null;
};

/** Observed Stripe subscription facts from an independent Stripe API read. */
export interface ObservedStripeSubscription {
  id: string;
  interval: string;
  recurringUnitAmount: number;
  status: string;
  trialEnd: number | null;
}

const ENDED_SUBSCRIPTION_STATUSES = new Set(["canceled", "incomplete_expired"]);

/** Read one Stripe subscription directly from Stripe without modifying it. */
export const observeStripeSubscription = async (
  secretKey: string,
  subscriptionId: string,
): Promise<ObservedStripeSubscription> => {
  const raw = await stripeApi<StripeSubscriptionResponse>(
    secretKey,
    `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
  );
  const id = requiredField(raw.id, "stripe", "id on subscription");
  const status = requiredField(raw.status, "stripe", "status on subscription");
  const items = requiredField(
    raw.items?.data,
    "stripe",
    "items.data on subscription",
  );
  const [firstItem] = items;
  const unitAmount = requiredField(
    firstItem?.price?.unit_amount,
    "stripe",
    "price.unit_amount on subscription item",
  );
  const interval = requiredField(
    firstItem?.price?.recurring?.interval,
    "stripe",
    "price.recurring.interval on subscription item",
  );
  const quantity = firstItem?.quantity ?? 1;
  return {
    id,
    interval,
    recurringUnitAmount: unitAmount * quantity,
    status,
    trialEnd: raw.trial_end ?? null,
  };
};

/** Extract the paid PaymentIntent id from a subscription checkout's invoice. */
const invoicePaymentIntentOf = async (
  secretKey: string,
  invoiceId: string,
): Promise<string> => {
  const invoice = await stripeApi<StripeInvoicePaymentsResponse>(
    secretKey,
    `/v1/invoices/${encodeURIComponent(invoiceId)}?expand[]=payments`,
  );
  const payments = requiredField(
    invoice.payments?.data,
    "stripe",
    `payments.data on invoice ${invoiceId}`,
  );
  const paidIntent = payments.find(
    (entry) =>
      entry.status === "paid" && entry.payment?.type === "payment_intent",
  )?.payment?.payment_intent;
  return requiredField(
    paidIntent,
    "stripe",
    `paid payment_intent on invoice ${invoiceId}`,
  );
};

/** The PaymentIntent (and optional Subscription) a paid checkout session names. */
const paymentDetailsOf = async (
  secretKey: string,
  checkoutSessionId: string,
): Promise<{ paymentIntentId: string; subscriptionId?: string }> => {
  const session = await stripeApi<StripeCheckoutSessionResponse>(
    secretKey,
    `/v1/checkout/sessions/${encodeURIComponent(checkoutSessionId)}`,
  );
  if (session.mode === "subscription") {
    const subscriptionId = requiredField(
      session.subscription,
      "stripe",
      `subscription on checkout session ${checkoutSessionId}`,
    );
    const invoiceId = requiredField(
      session.invoice,
      "stripe",
      `invoice on checkout session ${checkoutSessionId}`,
    );
    const paymentIntentId = await invoicePaymentIntentOf(secretKey, invoiceId);
    return { paymentIntentId, subscriptionId };
  }
  return {
    paymentIntentId: requiredField(
      session.payment_intent,
      "stripe",
      `payment_intent on checkout session ${checkoutSessionId}`,
    ),
  };
};

/** Cancel a scenario-owned subscription in teardown if it is still live so
 * failed runs do not leak active test subscriptions in the sandbox account. */
const cleanupSubscription = async (
  secretKey: string,
  subscriptionId: string,
): Promise<void> => {
  const current = await observeStripeSubscription(secretKey, subscriptionId);
  if (ENDED_SUBSCRIPTION_STATUSES.has(current.status)) return;
  await stripeApi(
    secretKey,
    `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
    "DELETE",
  );
  log(`  cancelled leaked Stripe subscription ${subscriptionId} in teardown`);
};

type StripeRefund = {
  amount?: number;
  currency?: string;
  status?: string;
};

type StripeWebhookEndpointPage = {
  data?: { id: string; url?: string }[];
  has_more?: boolean;
};

/** Delete matching Stripe webhook endpoints across all pages, returning how
 * many were removed. */
const deleteMatchingWebhookEndpoints = async (
  secretKey: string,
  exactUrl: string,
  startingAfter?: string,
): Promise<number> => {
  const cursor = startingAfter
    ? `&starting_after=${encodeURIComponent(startingAfter)}`
    : "";
  const page = await stripeApi<StripeWebhookEndpointPage>(
    secretKey,
    `/v1/webhook_endpoints?limit=100${cursor}`,
  );
  // A 2xx list answer without its documented `data` array is a malformed
  // boundary, not an empty account — it must not pass as "nothing there".
  const endpoints = requiredField(
    page.data,
    "stripe",
    "data on the webhook endpoint list",
  );
  const matching = endpoints.filter((endpoint) => endpoint.url === exactUrl);
  for (const endpoint of matching) {
    await stripeApi(
      secretKey,
      `/v1/webhook_endpoints/${endpoint.id}`,
      "DELETE",
    );
    log(`  deleted this scenario's Stripe webhook endpoint ${endpoint.id}`);
  }
  const lastEndpoint = endpoints.at(-1);
  const rest =
    page.has_more && lastEndpoint !== undefined
      ? await deleteMatchingWebhookEndpoints(
          secretKey,
          exactUrl,
          lastEndpoint.id,
        )
      : 0;
  return matching.length + rest;
};

export const stripe: PaymentProvider = {
  /**
   * Delete all and only the webhook endpoints pointing at THIS scenario's
   * exact webhook URL, walking the list with proper pagination. Exact URL
   * matching also cleans an endpoint left by a configuration step that failed
   * before its id could be recorded, and never touches another consumer's
   * endpoint — unlike the account-wide sweep this replaces. Failures throw:
   * a leaked endpoint fails the scenario.
   */
  cleanup: async (owned, secrets): Promise<void> => {
    const secretKey = secrets.secretKey;
    const exactUrl = `${owned.publicBaseUrl}/payment/webhook`;
    const deleted = await deleteMatchingWebhookEndpoints(secretKey, exactUrl);
    if (deleted === 0) {
      log("  no Stripe webhook endpoints to clean for this URL");
    }
    if (owned.subscriptionId) {
      await cleanupSubscription(secretKey, owned.subscriptionId);
    }
  },

  configure: configureProvider("stripe", async (session, secrets) => {
    // The second save rotates the endpoint through the app's production cleanup
    // path. The connection result then proves only the replacement remains.
    const credentials = { stripeSecretKey: secrets.secretKey };
    await saveCredentials(session, "stripe", credentials);
    await saveCredentials(session, "stripe", credentials);
    await testStripeConnection(session);
  }),
  name: "stripe",

  observeRefund: refundObservationVia(
    "stripe",
    (checkout, secrets) =>
      stripeApi<{ data?: StripeRefund[] }>(
        secrets.secretKey,
        `/v1/refunds?payment_intent=${encodeURIComponent(
          checkout.paymentIntentId,
        )}&limit=100`,
      ),
    (list) => {
      // Same boundary rule as the endpoint list: a missing `data` array is a
      // malformed answer, never "no refunds yet".
      const refunds = requiredField(
        list.data,
        "stripe",
        "data on the refund list",
      );
      // Nothing settled yet would make the sum a lie — report pending.
      const succeeded = refunds.filter(
        (refund) => refund.status === "succeeded",
      );
      if (succeeded.length === 0 || succeeded.length !== refunds.length) {
        return null;
      }
      return {
        amount: succeeded.reduce(
          (sum, refund) =>
            sum +
            requiredField(
              refund.amount,
              "stripe",
              "amount on a succeeded refund",
            ),
          0,
        ),
        currency: succeeded[0]?.currency,
      };
    },
  ),

  payHostedCheckout: hostedCheckout(
    "Filling Stripe Checkout hosted page…",
    async (page, ctx): Promise<PaidSandboxCheckout> => {
      const checkoutSessionId = sessionFromUrl(page.url());
      // Stripe Checkout renders either inside a cross-origin Habanero Elements
      // iframe (`/g/pay/...`) or at the top level (`/c/pay/...`). `fillCard`
      // searches the page and every child frame via standard autocomplete and
      // classic fallback selectors. Email is prefilled from the booking; US ZIP
      // (42424) matches the account's billing country.
      await fillCard(
        page,
        {
          cvc: "123",
          expiry: "1234",
          name: "E2E Tester",
          number: "4242424242424242",
          postal: "42424",
        },
        { type: true },
      );
      // Stripe can pre-check Link opt-in ("Save my information for faster
      // checkout"), which makes a phone number required and blocks Pay.
      await uncheckFirst(page, "Link 'save my information' opt-in", [
        'input[name="linkOptIn"]',
        'button[role="switch"][aria-labelledby="Field-linkOptInLabel"]',
        "#enableStripePass",
        'input[name="enableStripePass"]',
        'input[name="linkSignUpOptIn"]',
      ]);
      await clickFirst(page, "pay button", [
        'button[data-testid="payment-form-submit-button"]',
        'button[data-testid="hosted-payment-submit-button"]',
        ".SubmitButton",
        'button[type="submit"]',
        'button:has-text("Subscribe")',
        'button:has-text("Pay")',
      ]);

      // The browser is heading back to the app's return URL (held or real —
      // a held route still commits to that URL).
      const returnUrl = await awaitReturnToApp("stripe", page, ctx.baseUrl);
      const { paymentIntentId, subscriptionId } = await paymentDetailsOf(
        ctx.secrets.secretKey,
        checkoutSessionId,
      );
      log(
        `  Stripe checkout ${checkoutSessionId} paid (PaymentIntent ${paymentIntentId}` +
          (subscriptionId ? `, Subscription ${subscriptionId}` : "") +
          ")",
      );
      return {
        checkoutSessionId,
        paymentIntentId,
        provider: "stripe",
        returnUrl,
        ...(subscriptionId === undefined ? {} : { subscriptionId }),
      };
    },
  ),
  setupCountry: "US",
};

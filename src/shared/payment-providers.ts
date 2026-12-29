// effects: pure
/**
 * Provider *behaviour* is loaded on demand, because it carries the SDK. Every
 * provider fact that does NOT need the SDK lives here. Callers can inspect a
 * provider without paying to load its SDK.
 *
 * Code outside this file must not branch on a provider name. A fact that differs
 * between providers is a column here, and the caller reads the column.
 */

import { mapNotNullish } from "#fp";
import { t } from "#i18n";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { STRIPE_CHECKOUT_EVENTS } from "#shared/stripe/webhook-events.ts";
import type { PaymentProviderType } from "#types";

/** Whether one exact refund request can safely be repeated. A keyed provider
 * takes an idempotency key and lands a repeat on the original refund. A
 * keyless one has no such key, so asking twice pays twice. */
export type RefundProviderCapability = "keyed" | "keyless";

type PaymentProviderMeta = {
  /** The webhook event names that report a checkout as completed. */
  readonly checkoutCompletedEventTypes: readonly string[];
  /** Origins the provider's hosted checkout posts to, so the page's
   * `form-action` policy lets the buyer leave for it. `sandbox` is named only
   * where the provider hosts its test checkout somewhere else. Without it, the
   * live origins serve both. */
  readonly checkoutFormOrigins: {
    readonly live: readonly string[];
    readonly sandbox?: readonly string[];
  };
  /** The settings key where this provider stores its secret credential. */
  readonly credentialKey: string;
  readonly credentialRequiredKey: string;
  readonly credentialsSavedKey: string;
  /** Human-readable display name — radio label and prose. */
  readonly label: string;
  readonly refundCapability: RefundProviderCapability;
  /** The settings-form field carrying this provider's secret credential. The
   * form renders this name, masks stored values by it, and reads the mask back
   * on save. Changing it moves all three together. */
  readonly secretField: string;
  /** How this provider's webhook is wired, or null when it sends none.
   *
   * One nullable column keeps three related facts aligned: the signature header,
   * whether the endpoint refuses unsigned requests, and whether domain changes
   * need webhook updates. A provider whose webhooks are unsigned re-establishes
   * authenticity by reading its own API back instead. */
  readonly webhook: {
    /** Request header carrying the signature. */
    readonly signatureHeader: string;
    /** Catalog key naming what the operator must redo after a domain change. */
    readonly domainChangeFixKey: string;
  } | null;
  /** Upper-case ISO 4217 codes, or `null` when it takes every currency. */
  readonly currencies: ReadonlySet<string> | null;
  /** Where a checkout's order rests. `sealed-bundle`: sealed in our database,
   * with only its token in the provider's metadata, so no metadata cap can
   * refuse an order. `staged-row`: the checkout's own staging row holds the
   * order (SumUp, which keeps no metadata of ours). */
  readonly orderCarrier: "sealed-bundle" | "staged-row";
};

/** Square's buyer-facing checkout hosts are the same in both environments.
 * Only the three API hosts move, so the environment is one word. */
const squareCheckoutOrigins = (apiDomain: string): readonly string[] => [
  "https://square.link",
  "https://checkout.square.site",
  "https://*.squarecdn.com",
  "https://geoissuer.cardinalcommerce.com",
  `https://connect.${apiDomain}`,
  `https://pci-connect.${apiDomain}`,
  `https://api.${apiDomain}`,
];

/** Provider metadata keyed by identifier. Declaration order drives the settings
 * radio list, so keep it in the display order for operators. */
export const PAYMENT_PROVIDERS = {
  square: {
    checkoutCompletedEventTypes: ["payment.updated"],
    checkoutFormOrigins: {
      live: squareCheckoutOrigins("squareup.com"),
      sandbox: squareCheckoutOrigins("squareupsandbox.com"),
    },
    /* jscpd:ignore-start -- static payment provider config table */
    credentialKey: CONFIG_KEYS.SQUARE_ACCESS_TOKEN,
    credentialRequiredKey: "error.square_token_required",
    credentialsSavedKey: "success.provider_credentials_updated",
    currencies: null,
    label: "Square",
    orderCarrier: "sealed-bundle",
    refundCapability: "keyed",
    secretField: "squareAccessToken",
    webhook: {
      domainChangeFixKey: "settings.domain_warning.square",
      signatureHeader: "x-square-hmacsha256-signature",
    },
  },
  stripe: {
    checkoutCompletedEventTypes: STRIPE_CHECKOUT_EVENTS,
    checkoutFormOrigins: { live: ["https://checkout.stripe.com"] },
    credentialKey: CONFIG_KEYS.STRIPE_SECRET_KEY,
    credentialRequiredKey: "error.stripe_key_required",
    credentialsSavedKey: "success.stripe_updated",
    currencies: null,
    label: "Stripe",
    orderCarrier: "sealed-bundle",
    refundCapability: "keyed",
    secretField: "stripeSecretKey",
    webhook: {
      domainChangeFixKey: "settings.domain_warning.stripe",
      signatureHeader: "stripe-signature",
    },
    /* jscpd:ignore-end */
  },
  sumup: {
    checkoutCompletedEventTypes: ["CHECKOUT_STATUS_CHANGED"],
    // The docs list checkout.sumup.com, and pay.sumup.com is also used, so the
    // policy allows both.
    checkoutFormOrigins: {
      live: ["https://checkout.sumup.com", "https://pay.sumup.com"],
    },
    credentialKey: CONFIG_KEYS.SUMUP_API_KEY,
    credentialRequiredKey: "error.sumup_key_required",
    credentialsSavedKey: "success.provider_credentials_updated",
    // Mirrors the SumUp SDK's Currency union.
    currencies: new Set([
      "BGN",
      "BRL",
      "CHF",
      "CLP",
      "COP",
      "CZK",
      "DKK",
      "EUR",
      "GBP",
      "HRK",
      "HUF",
      "NOK",
      "PLN",
      "RON",
      "SEK",
      "USD",
    ]),
    label: "SumUp",
    orderCarrier: "staged-row",
    refundCapability: "keyless",
    secretField: "sumupApiKey",
    webhook: null,
  },
} as const satisfies Record<PaymentProviderType, PaymentProviderMeta>;

/** Provider ids in declared order. */
export const PAYMENT_PROVIDER_IDS = Object.keys(
  PAYMENT_PROVIDERS,
) as PaymentProviderType[];

/** Why a provider cannot take the site currency, or `null` when it can. */
export const providerCurrencyBlock = (
  id: PaymentProviderType,
  currency: string,
): string | null => {
  const { currencies, label } = PAYMENT_PROVIDERS[id];
  if (currencies === null || currencies.has(currency.toUpperCase())) {
    return null;
  }
  return t("error.provider_currency_unsupported", {
    currency,
    provider: label,
  });
};

/** Webhook signature headers of every provider that signs its webhooks. */
export const WEBHOOK_SIGNATURE_HEADERS: string[] = mapNotNullish(
  (id: PaymentProviderType) => PAYMENT_PROVIDERS[id].webhook?.signatureHeader,
)(PAYMENT_PROVIDER_IDS);

/** How one provider's webhook is wired, or null when it sends none. */
export const providerWebhook = (
  id: PaymentProviderType,
): PaymentProviderMeta["webhook"] => PAYMENT_PROVIDERS[id].webhook;

/** The settings key where one provider keeps its secret credential. */
export const providerCredentialKey = (id: PaymentProviderType): string => {
  const meta: PaymentProviderMeta = PAYMENT_PROVIDERS[id];
  return meta.credentialKey;
};

/** The origins one provider's hosted checkout posts to, in the environment
 * the site is set up for. A provider without its own sandbox checkout uses
 * its live origins in both. */
export const providerCheckoutFormOrigins = (
  id: PaymentProviderType,
  sandbox: boolean,
): readonly string[] => {
  // Read through the declared shape: `as const` narrows each entry to its own
  // literal, and only the declaration says a sandbox list is optional.
  const meta: PaymentProviderMeta = PAYMENT_PROVIDERS[id];
  const { live, sandbox: sandboxOrigins } = meta.checkoutFormOrigins;
  return sandbox && sandboxOrigins !== undefined ? sandboxOrigins : live;
};

/** Whether one provider's webhook event reports a checkout as completed. */
export const isCheckoutCompletedEvent = (
  id: PaymentProviderType,
  eventType: string,
): boolean => {
  // Read through the declared shape: `as const` narrows each list to its own
  // literals.
  const meta: PaymentProviderMeta = PAYMENT_PROVIDERS[id];
  return meta.checkoutCompletedEventTypes.includes(eventType);
};

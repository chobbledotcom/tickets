/**
 * What a provider answered to a new checkout session, named once. Every
 * surface that starts a checkout reads the answer through
 * {@link startCheckoutWith}, then maps each kind to its own response.
 */

import { ProviderCheckoutError } from "#payment/checkout-failure.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import {
  type CheckoutIntent,
  type CheckoutSessionResult,
  getActivePaymentProvider,
  type PaymentProvider,
} from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import { tryResultAsync } from "#shared/result.ts";

/** A checkout the buyer can go to, the provider's own refusal, or no session. */
export type CheckoutOutcome =
  | { kind: "checkout"; checkoutUrl: string; sessionId: string }
  | { kind: "checkout_refused"; error: string }
  | { kind: "checkout_failed" };

const checkoutOutcome = (result: CheckoutSessionResult): CheckoutOutcome => {
  if (!result) return { kind: "checkout_failed" };
  if ("error" in result) {
    return { error: result.error, kind: "checkout_refused" };
  }
  return {
    checkoutUrl: result.checkoutUrl,
    kind: "checkout",
    sessionId: result.sessionId,
  };
};

/** Ask this provider for a checkout session, and name its answer. */
export const startCheckoutWith = async (
  provider: PaymentProvider,
  intent: CheckoutIntent,
  baseUrl: string,
): Promise<CheckoutOutcome> => {
  const result = await tryResultAsync(() =>
    provider.createCheckoutSession(intent, baseUrl),
  );
  if (result.ok) return checkoutOutcome(result.value);
  if (!(result.error instanceof ProviderCheckoutError)) throw result.error;
  logError({ code: ErrorCode.PAYMENT_CHECKOUT, detail: result.error.message });
  return checkoutOutcome(null);
};

/** Start a checkout with the provider of the site. A caller reaches this only
 * while payments are on, so the provider exists. */
export const startActiveCheckout = async (
  intent: CheckoutIntent,
  baseUrl: string,
): Promise<CheckoutOutcome> =>
  startCheckoutWith(
    requireValue(
      await getActivePaymentProvider(),
      "Payments are on with no provider",
    ),
    intent,
    baseUrl,
  );

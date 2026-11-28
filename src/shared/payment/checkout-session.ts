/**
 * Map each provider's create result through the same checkout guard.
 */

import { checkoutFailure } from "#payment/checkout-failure.ts";
import type { PricedOrder } from "#shared/checkout-pricing.ts";
import {
  assembleCheckoutMetadata,
  withCheckoutError,
} from "#shared/payment-helpers.ts";
import type {
  CheckoutIntent,
  CheckoutSessionResult,
} from "#shared/payments.ts";
import { subscriptionCheckoutError } from "#shared/subscriptions/checkout-rules.ts";
import type { PaymentProviderType } from "#types";

/** The signed metadata every provider carries. The tax policy is frozen at
 * pricing time, so later settings changes cannot move a checkout on its way. */
export const checkoutMetadata = (
  provider: PaymentProviderType,
  intent: CheckoutIntent,
  order: PricedOrder,
  amount: number,
): Promise<Record<string, string>> =>
  assembleCheckoutMetadata(
    provider,
    { ...intent, taxPolicy: order.tax.policy },
    amount,
  );

type SuccessfulCheckoutResult = Exclude<
  CheckoutSessionResult,
  null | { error: string }
>;

/** Read the created checkout a provider answered with. A checkout the buyer
 * cannot be sent to is an answer we cannot use. It is therefore refused in the
 * words every other unusable provider answer is refused in. */
const createdCheckout = (
  provider: PaymentProviderType,
  sessionId: string | undefined,
  url: string | undefined | null,
): SuccessfulCheckoutResult => {
  if (!sessionId || !url) throw checkoutFailure.invalidResponse(provider);
  return { checkoutUrl: url, sessionId };
};

type CreatedCheckout<Id extends string> = Record<Id, string | undefined> & {
  url?: string | null | undefined;
};

/** Check a provider's checkout id and hosted URL before returning them. */
export const makeCreateCheckoutSession =
  <Id extends string>(
    provider: PaymentProviderType,
    create: (
      intent: CheckoutIntent,
      baseUrl: string,
    ) => Promise<CreatedCheckout<Id> | null>,
    idField: Id,
  ): ((
    intent: CheckoutIntent,
    baseUrl: string,
  ) => Promise<CheckoutSessionResult>) =>
  (intent, baseUrl) =>
    withCheckoutError(async () => {
      const refusal = subscriptionCheckoutError(provider, intent);
      if (refusal !== null) return { error: refusal };
      const result = await create(intent, baseUrl);
      if (result === null) return null;
      return createdCheckout(provider, result[idField], result.url);
    });

// effects: pure
/** The unforgeable permit carried by every provider refund call. */

import type { ProviderReader } from "#payment/provider-read.ts";
import {
  type RefundAttemptResult,
  type RefundRequest,
  refundWithOneReread,
} from "#payment/refund-attempt.ts";
import { requireRefundGeneration } from "#payment/refund-generation.ts";
import type { ChargeMoney } from "#payment/resources.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import type { PaymentProviderType } from "#types";

export type KeyedProvider = {
  [Provider in PaymentProviderType]: (typeof PAYMENT_PROVIDERS)[Provider]["refundCapability"] extends "keyed"
    ? Provider
    : never;
}[PaymentProviderType];

export type KeylessProvider = Exclude<PaymentProviderType, KeyedProvider>;

/** Whether this provider refunds without an idempotency key, read from the
 * registry's declared capability. The permit type follows: a keyed provider's
 * authorization must carry its key, a keyless one must not. The one way to
 * branch on the capability — never on a provider name. */
export const isKeylessProvider = (
  provider: PaymentProviderType,
): provider is KeylessProvider =>
  PAYMENT_PROVIDERS[provider].refundCapability === "keyless";

type RefundSendIdentity<Provider extends PaymentProviderType> = {
  readonly generation: number;
  readonly identityIndex: string;
  readonly provider: Provider;
};

export type KeyedRefundAuthorization<
  Provider extends KeyedProvider = KeyedProvider,
> = RefundSendIdentity<Provider> & {
  readonly capability: "keyed";
  readonly idempotencyKey: string;
};

export type KeylessRefundAuthorization<
  Provider extends KeylessProvider = KeylessProvider,
> = RefundSendIdentity<Provider> & {
  readonly capability: "keyless";
};

/** The permit shape one provider takes, read off its declared capability: a
 * keyed provider must carry an idempotency key, a keyless one must not. */
export type RefundAuthorization<
  Provider extends PaymentProviderType = PaymentProviderType,
> = Provider extends KeyedProvider
  ? KeyedRefundAuthorization<Provider>
  : Provider extends KeylessProvider
    ? KeylessRefundAuthorization<Provider>
    : never;

const durableRefundPermit: unique symbol = Symbol("durable refund permit");

type AuthorizedRefundRequestFor<Authorization extends RefundAuthorization> =
  RefundRequest & {
    readonly authorization: Authorization;
    readonly [durableRefundPermit]: true;
  };

/** A request that the durable refund authority has explicitly armed. */
export type AuthorizedRefundRequest<
  Provider extends PaymentProviderType = PaymentProviderType,
> = AuthorizedRefundRequestFor<RefundAuthorization<Provider>>;

const requireText = (value: string, name: string): void => {
  if (value.length === 0) throw new Error(`Refund ${name} must not be blank`);
};

/**
 * Mint the provider-bound permit after the durable authority arms it.
 * Production imports are restricted to that authority by a code-quality gate.
 */
export const authorizeDurableRefundSend = <
  Authorization extends RefundAuthorization,
>(
  request: RefundRequest,
  authorization: Authorization,
): AuthorizedRefundRequestFor<Authorization> => {
  requireRefundGeneration(authorization.generation);
  requireText(authorization.identityIndex, "identity index");
  if (
    authorization.capability !==
    PAYMENT_PROVIDERS[authorization.provider].refundCapability
  ) {
    throw new Error("Refund authorization does not match its provider");
  }
  if (authorization.capability === "keyed") {
    requireText(authorization.idempotencyKey, "idempotency key");
  }

  const sealedAuthorization: Authorization = Object.freeze({
    ...authorization,
  });
  const authorized: AuthorizedRefundRequestFor<Authorization> = {
    authorization: sealedAuthorization,
    ...request,
    [durableRefundPermit]: true,
  };
  Object.defineProperty(authorized, durableRefundPermit, {
    enumerable: false,
    value: true,
  });
  return Object.freeze(authorized);
};

/** Refuse a permit minted for a different provider before any network call. */
export function requireProviderRefundAuthorization<
  Provider extends PaymentProviderType,
>(
  request: AuthorizedRefundRequest,
  provider: Provider,
): asserts request is AuthorizedRefundRequest<Provider> {
  if (
    request[durableRefundPermit] !== true ||
    request.authorization.provider !== provider ||
    request.authorization.capability !==
      PAYMENT_PROVIDERS[provider].refundCapability
  ) {
    throw new Error(`Refund authorization does not permit ${provider}`);
  }
}

/** A keyed provider's refund call: refuse a permit for another provider, send
 * the refund, and read the charge once more after an inconclusive answer. */
export const keyedRefund = <Provider extends KeyedProvider>(
  provider: Provider,
  send: (
    request: AuthorizedRefundRequest<Provider>,
  ) => Promise<RefundAttemptResult>,
  readCharge: ProviderReader<ChargeMoney>,
): ((request: AuthorizedRefundRequest) => Promise<RefundAttemptResult>) =>
  refundWithOneReread((request: AuthorizedRefundRequest) => {
    requireProviderRefundAuthorization(request, provider);
    return send(request);
  }, readCharge);

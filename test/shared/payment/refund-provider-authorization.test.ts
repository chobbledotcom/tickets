import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type { RefundRequest } from "#payment/refund-attempt.ts";
import {
  type AuthorizedRefundRequest,
  authorizeDurableRefundSend,
  isKeylessProvider,
  type RefundAuthorization,
  requireProviderRefundAuthorization,
} from "#payment/refund-provider-authorization.ts";
import {
  PAYMENT_PROVIDER_IDS,
  PAYMENT_PROVIDERS,
} from "#shared/payment-providers.ts";
import { chargeMoney } from "#test-utils/payment-state.ts";

const request: RefundRequest = {
  charge: chargeMoney(),
  paymentReference: "provider_reference",
};

const keyedAuthorization = {
  capability: "keyed",
  generation: 1,
  idempotencyKey: "persisted-provider-key",
  identityIndex: "blind-request-index",
  provider: "stripe",
} as const satisfies RefundAuthorization<"stripe">;

describe("durable refund provider authorization", () => {
  test("answers keyless exactly where the registry declares it", () => {
    // The guard is the registry read, so the two can never disagree.
    for (const provider of PAYMENT_PROVIDER_IDS) {
      expect(isKeylessProvider(provider), provider).toBe(
        PAYMENT_PROVIDERS[provider].refundCapability === "keyless",
      );
    }
  });

  test("names SumUp as the one keyless provider today", () => {
    expect(isKeylessProvider("sumup")).toBe(true);
    expect(isKeylessProvider("stripe")).toBe(false);
    expect(isKeylessProvider("square")).toBe(false);
  });

  test("mints one frozen provider-bound request", () => {
    const mutableAuthorization = {
      ...keyedAuthorization,
      idempotencyKey: String(keyedAuthorization.idempotencyKey),
    };
    const authorized = authorizeDurableRefundSend(
      request,
      mutableAuthorization,
    );
    mutableAuthorization.idempotencyKey = "tampered-after-arming";

    expect(authorized).toEqual({
      authorization: keyedAuthorization,
      ...request,
    });
    expect(Object.isFrozen(authorized)).toBe(true);
    expect(Object.isFrozen(authorized.authorization)).toBe(true);
    expect(() =>
      requireProviderRefundAuthorization(authorized, "stripe"),
    ).not.toThrow();
  });

  test("refuses authority minted for another provider", () => {
    const authorized = authorizeDurableRefundSend(request, keyedAuthorization);

    expect(() =>
      requireProviderRefundAuthorization(authorized, "square"),
    ).toThrow("does not permit square");
  });

  for (const [name, authorization, message] of [
    [
      "zero generation",
      { ...keyedAuthorization, generation: 0 },
      "must be a positive safe integer",
    ],
    [
      "fractional generation",
      { ...keyedAuthorization, generation: 1.5 },
      "must be a positive safe integer",
    ],
    [
      "blank identity",
      { ...keyedAuthorization, identityIndex: "" },
      "identity index must not be blank",
    ],
    [
      "blank provider key",
      { ...keyedAuthorization, idempotencyKey: "" },
      "idempotency key must not be blank",
    ],
  ] as const) {
    test(`refuses a ${name}`, () => {
      expect(() => authorizeDurableRefundSend(request, authorization)).toThrow(
        message,
      );
    });
  }

  test("refuses a capability that contradicts its provider", () => {
    const contradictory = JSON.parse(
      JSON.stringify({
        capability: "keyless",
        generation: 1,
        identityIndex: "blind-request-index",
        provider: "stripe",
      }),
    );

    expect(() => authorizeDurableRefundSend(request, contradictory)).toThrow(
      "does not match its provider",
    );
  });

  test("takes every provider's capability from the one registry", () => {
    expect(
      Object.fromEntries(
        PAYMENT_PROVIDER_IDS.map((id) => [
          id,
          PAYMENT_PROVIDERS[id].refundCapability,
        ]),
      ),
    ).toEqual({ square: "keyed", stripe: "keyed", sumup: "keyless" });
  });
});

// @ts-expect-error Plain evidence has no durable send permit.
const unauthorized: AuthorizedRefundRequest = request;
const squareRequest = authorizeDurableRefundSend(request, {
  capability: "keyed",
  generation: 1,
  idempotencyKey: "square-key",
  identityIndex: "square-index",
  provider: "square",
});
// @ts-expect-error A Square authorization cannot be used as Stripe authority.
const wrongProvider: AuthorizedRefundRequest<"stripe"> = squareRequest;
void unauthorized;
void wrongProvider;

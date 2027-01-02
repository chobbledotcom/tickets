import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import type { RefundUncertaintyReason } from "#payment/refund-attempt.ts";
import { REFUND_NETWORK_RETRIES } from "#payment/refund-network.ts";
import {
  type ProviderTransportError,
  providerDetail,
  transportError,
} from "#payment/transport-error.ts";
import { stripeApi } from "#shared/stripe/index.ts";
import { stripePaymentProvider } from "#shared/stripe/provider.ts";
import type { StripeRefund } from "#shared/stripe/schemas.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { gbp } from "#test-utils/payment-state.ts";
import {
  stripeApiError,
  stripeChargeMoney,
  stripeClient,
  stripeRefundRequest,
} from "#test-utils/stripe/fixtures.ts";
import { describeStripe } from "#test-utils/stripe/harness.ts";
import { stripeRefund } from "#test-utils/stripe/payloads.ts";

describeStripe("Stripe refund outcomes", () => {
  const errors = setupErrorSpy();

  it("names an unconfigured provider without sending", async () => {
    expect(await stripeApi.refundCharge(stripeRefundRequest())).toEqual({
      kind: "not_sent",
      reason: "not_configured",
    });
  });

  const acceptedRefunds: readonly (readonly [
    NonNullable<StripeRefund["status"]>,
    "completed" | "accepted",
  ])[] = [
    ["succeeded", "completed"],
    ["pending", "accepted"],
    ["requires_action", "accepted"],
  ];
  for (const [status, expected] of acceptedRefunds) {
    it(`maps ${status} to ${expected}`, async () => {
      const client = await stripeClient();
      await withMocks(
        () =>
          stub(client.refunds, "create", () =>
            Promise.resolve(
              stripeRefund({
                id: `re_${status}`,
                payment_intent: "pi_refund",
                status,
              }),
            ),
          ),
        async () => {
          expect(
            await stripeApi.refundCharge(stripeRefundRequest("pi_refund")),
          ).toEqual({
            amount: gbp(1000),
            kind: expected,
          });
        },
      );
    });
  }

  for (const status of ["failed", "canceled"] as const) {
    it(`maps ${status} to a definite rejection`, async () => {
      const client = await stripeClient();
      await withMocks(
        () =>
          stub(client.refunds, "create", () =>
            Promise.resolve(
              stripeRefund({
                payment_intent: "pi_refund",
                status,
              }),
            ),
          ),
        async () => {
          expect(
            await stripeApi.refundCharge(stripeRefundRequest("pi_refund")),
          ).toEqual({ kind: "rejected", reason: status });
        },
      );
    });
  }

  it("sends the exact idempotency key carried by durable authority", async () => {
    const client = await stripeClient();
    const create = stub(client.refunds, "create", () =>
      Promise.resolve(stripeRefund({ payment_intent: "pi_stable" })),
    );
    await withMocks(
      () => create,
      async () => {
        expect(
          await stripeApi.refundCharge(
            stripeRefundRequest(
              "pi_stable",
              1000,
              "GBP",
              "persisted-refund-generation-one",
            ),
          ),
        ).toHaveProperty("kind", "completed");
      },
    );
    expect(create.calls[0]?.args).toEqual([
      { amount: 1000, payment_intent: "pi_stable" },
      "persisted-refund-generation-one",
      { maxNetworkRetries: REFUND_NETWORK_RETRIES.stripe },
    ]);
  });

  it("sends the exact amount admitted from the charge reading", async () => {
    const client = await stripeClient();
    const create = stub(client.refunds, "create", () =>
      Promise.resolve(
        stripeRefund({ amount: 731, payment_intent: "pi_exact" }),
      ),
    );
    await withMocks(
      () => create,
      async () => {
        expect(
          await stripeApi.refundCharge(stripeRefundRequest("pi_exact", 731)),
        ).toHaveProperty("kind", "completed");
      },
    );
    expect(create.calls[0]?.args[0]).toEqual({
      amount: 731,
      payment_intent: "pi_exact",
    });
  });

  const invalidRefunds: readonly (readonly [
    StripeRefund,
    RefundUncertaintyReason,
  ])[] = [
    [
      stripeRefund({ amount: 999, payment_intent: "pi_refund" }),
      "mismatched_money",
    ],
    [
      stripeRefund({ amount: -1, payment_intent: "pi_refund" }),
      "malformed_money",
    ],
    [
      stripeRefund({ currency: "usd", payment_intent: "pi_refund" }),
      "mismatched_money",
    ],
    [stripeRefund({ payment_intent: "pi_other" }), "mismatched_parent"],
    [
      stripeRefund({ payment_intent: "pi_refund", status: null }),
      "unsupported_status",
    ],
  ];
  for (const [refund, reason] of invalidRefunds) {
    it(`refuses a refund answer with ${reason}`, async () => {
      const client = await stripeClient();
      await withMocks(
        () => stub(client.refunds, "create", () => Promise.resolve(refund)),
        async () => {
          expect(
            await stripeApi.refundCharge(stripeRefundRequest("pi_refund")),
          ).toEqual({ kind: "uncertain", reason });
        },
      );
    });
  }

  const transportFailures: readonly (readonly [
    ProviderTransportError,
    RefundUncertaintyReason,
  ])[] = [
    [stripeApiError(408), "timeout"],
    [stripeApiError(409), "provider_error"],
    [stripeApiError(429), "rate_limited"],
    [stripeApiError(500), "provider_error"],
    [stripeApiError(504), "timeout"],
    [
      transportError.unreachable(providerDetail.stripe(), "network_error"),
      "network_error",
    ],
    [transportError.unreachable(providerDetail.stripe(), "timeout"), "timeout"],
    [transportError.unusable(providerDetail.stripe()), "malformed_response"],
  ];
  for (const [error, reason] of transportFailures) {
    it(`classifies an uncertain ${reason} answer`, async () => {
      const client = await stripeClient();
      await withMocks(
        () => stub(client.refunds, "create", () => Promise.reject(error)),
        async () => {
          expect(
            await stripeApi.refundCharge(stripeRefundRequest("pi_refund")),
          ).toEqual({ kind: "uncertain", reason });
          expect(errors.contains("E_STRIPE_REFUND")).toBe(true);
          expect(errors.contains(`outcome=uncertain reason=${reason}`)).toBe(
            true,
          );
        },
      );
    });
  }

  for (const status of [400, 402, 404]) {
    it(`treats an authoritative ${status} refusal as rejected`, async () => {
      const client = await stripeClient();
      await withMocks(
        () =>
          stub(client.refunds, "create", () =>
            Promise.reject(stripeApiError(status)),
          ),
        async () => {
          expect(
            await stripeApi.refundCharge(stripeRefundRequest("pi_refund")),
          ).toEqual({ kind: "rejected", reason: "rejected" });
          expect(errors.contains("E_STRIPE_REFUND")).toBe(true);
          expect(errors.contains("outcome=rejected reason=rejected")).toBe(
            true,
          );
        },
      );
    });
  }

  it("keeps a malformed 400 error body as a definite rejection", async () => {
    const client = await stripeClient();
    const protocol = transportError.unusable(providerDetail.stripe(), 400);
    await withMocks(
      () => stub(client.refunds, "create", () => Promise.reject(protocol)),
      async () => {
        expect(
          await stripeApi.refundCharge(stripeRefundRequest("pi_refund")),
        ).toEqual({ kind: "rejected", reason: "rejected" });
      },
    );
  });

  it("lets unexpected implementation errors propagate", async () => {
    const client = await stripeClient();
    await withMocks(
      () =>
        stub(client.refunds, "create", () =>
          Promise.reject(new TypeError("broken adapter")),
        ),
      async () => {
        await expect(
          stripeApi.refundCharge(stripeRefundRequest("pi_refund")),
        ).rejects.toThrow("broken adapter");
        expect(errors.contains("E_STRIPE_REFUND")).toBe(true);
        expect(errors.contains("outcome=thrown reason=internal_error")).toBe(
          true,
        );
      },
    );
  });

  it("delegates a rejection and its fresh read through the adapter", async () => {
    const request = stripeRefundRequest("pi_refund");
    const answer = { kind: "rejected", reason: "rejected" } as const;
    using refund = stub(stripeApi, "refundCharge", () =>
      Promise.resolve(answer),
    );
    using read = stub(stripePaymentProvider, "readCharge", () =>
      Promise.resolve({ resource: stripeChargeMoney(), status: "found" }),
    );
    expect(await stripePaymentProvider.refundCharge(request)).toEqual(answer);
    expect(refund.calls[0]?.args).toEqual([request]);
    expect(read.calls[0]?.args).toEqual([request.paymentReference]);
  });
});

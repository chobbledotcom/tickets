import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { settings } from "#db/settings.ts";
import { REFUND_NETWORK_RETRIES } from "#payment/refund-network.ts";
import { providerDetail, transportError } from "#payment/transport-error.ts";
import { readSessionOrder } from "#routes/api/payment-processing/metadata.ts";
import {
  extractSessionMetadata,
  hasRequiredSessionMetadata,
} from "#shared/session-metadata.ts";
import type { StripeCheckoutSessionCreateParams } from "#shared/stripe/client.ts";
import { stripeClientRuntime } from "#shared/stripe/runtime.ts";
import { stripeApi } from "#shared/stripe.ts";
import {
  expectClosedCheckoutFailure,
  expectSameThrown,
} from "#test-utils/checkout-failure.ts";
import { checkoutIntent, checkoutItem } from "#test-utils/checkout-items.ts";
import { createTestDb, resetDb } from "#test-utils/db.ts";
import { testListing } from "#test-utils/factories.ts";
import { withMocks } from "#test-utils/mocks.ts";
import {
  lineFor,
  stripeCheckoutSession,
  stripeClient,
  stripeRefundRequest,
} from "#test-utils/stripe/fixtures.ts";
import { describeStripe } from "#test-utils/stripe/harness.ts";

describeStripe("stripe", () => {
  describe("client", () => {
    test("returns null when stripe key not set", async () => {
      const client = await stripeClientRuntime.get();
      expect(client).toBeNull();
    });

    test("returns client when stripe key is set in database", async () => {
      await settings.update.stripe.secretKey("sk_test_123");
      const client = await stripeClientRuntime.get();
      expect(client).not.toBeNull();
    });

    test("returns same client on subsequent calls", async () => {
      await settings.update.stripe.secretKey("sk_test_123");
      const client1 = await stripeClientRuntime.get();
      const client2 = await stripeClientRuntime.get();
      expect(client1).toBe(client2);
    });
  });

  describe("client configuration", () => {
    test("returns null after the key is removed", async () => {
      await settings.update.stripe.secretKey("sk_test_123");
      const client1 = await stripeClientRuntime.get();
      expect(client1).not.toBeNull();

      // Reset DB to clear the stripe key
      resetDb();
      await createTestDb();

      const client2 = await stripeClientRuntime.get();
      expect(client2).toBeNull();
    });
  });

  describe("retrieveCheckoutSession", () => {
    test("returns null when stripe key not set", async () => {
      const result = await stripeApi.retrieveCheckoutSession("cs_test_123");
      expect(result).toBeNull();
    });

    test("returns null for Stripe's explicit not-found answer", async () => {
      const client = await stripeClient();
      await withMocks(
        () =>
          stub(client.checkout.sessions, "retrieve", () =>
            Promise.reject(
              transportError.answered(
                providerDetail.stripe({
                  code: "resource_missing",
                  requestId: "req_missing",
                  type: "invalid_request_error",
                }),
                404,
              ),
            ),
          ),
        async (retrieveSpy) => {
          const result = await stripeApi.retrieveCheckoutSession("cs_test_123");
          expect(result).toBeNull();
          expect(retrieveSpy.calls[0]!.args).toEqual(["cs_test_123"]);
        },
      );
    });

    test("throws when an unexpected Stripe read fails", async () => {
      const client = await stripeClient();
      await withMocks(
        () =>
          stub(client.checkout.sessions, "retrieve", () =>
            Promise.reject(new Error("Network error")),
          ),
        async () => {
          await expect(
            stripeApi.retrieveCheckoutSession("cs_test_123"),
          ).rejects.toThrow("Stripe checkout could not be read");
        },
      );
    });

    test("fails loudly when Stripe returns a malformed checkout", async () => {
      const client = await stripeClient();
      await withMocks(
        () =>
          stub(client.checkout.sessions, "retrieve", () =>
            Promise.reject(transportError.unusable(providerDetail.stripe())),
          ),
        async () => {
          await expect(
            stripeApi.retrieveCheckoutSession("cs_test_123"),
          ).rejects.toThrow(
            "Stripe checkout could not be read (invalid:malformed_response)",
          );
        },
      );
    });
  });

  describe("readPaymentIntent", () => {
    test("expands and narrows the latest charge", async () => {
      const client = await stripeClient();
      await withMocks(
        () =>
          stub(client.paymentIntents, "retrieveWithLatestCharge", () =>
            Promise.resolve({
              id: "pi_refunded",
              latest_charge: {
                amount_captured: 1000,
                amount_refunded: 1000,
                captured: true,
                currency: "gbp",
                paid: true,
                status: "succeeded",
              },
            }),
          ),
        async (retrieveSpy) => {
          const result = await stripeApi.readPaymentIntent("pi_refunded");
          expect(result).toEqual({
            resource: {
              id: "pi_refunded",
              latest_charge: {
                amount_captured: 1000,
                amount_refunded: 1000,
                captured: true,
                currency: "gbp",
                paid: true,
                status: "succeeded",
              },
            },
            status: "found",
          });
          expect(retrieveSpy.calls[0]?.args).toEqual([
            "pi_refunded",
            { maxNetworkRetries: REFUND_NETWORK_RETRIES.stripe },
          ]);
        },
      );
    });
  });

  describe("mock configuration", () => {
    test("creates client with mock config when STRIPE_MOCK_HOST is set", async () => {
      // This test exercises the getMockConfig code path
      await settings.update.stripe.secretKey("sk_test_123");
      Deno.env.set("STRIPE_MOCK_HOST", "localhost");
      Deno.env.set("STRIPE_MOCK_PORT", "12111");

      // This will create a client with mock config, but won't make any API calls
      const client = await stripeClientRuntime.get();
      expect(client).not.toBeNull();
    });

    test("uses default port 12111 when STRIPE_MOCK_PORT not set", async () => {
      await settings.update.stripe.secretKey("sk_test_123");
      Deno.env.set("STRIPE_MOCK_HOST", "localhost");
      Deno.env.delete("STRIPE_MOCK_PORT");

      const client = await stripeClientRuntime.get();
      expect(client).not.toBeNull();
    });
  });

  describe("stripe-mock integration", () => {
    // These tests use the stripe-mock host and port chosen by the harness.

    test("retrieves checkout session with stripe-mock", async () => {
      await settings.update.stripe.secretKey("sk_test_mock");

      // First create a session using intent-based flow
      const listing = testListing({ unitPrice: 1000 });
      const createdSession = await stripeApi.createCheckoutSession(
        checkoutIntent({
          email: "john@example.com",
          items: [lineFor(listing)],
          name: "John Doe",
        }),
        "http://localhost:3000",
      );
      expect(createdSession).not.toBeNull();

      // Then retrieve it
      const retrievedSession = await stripeApi.retrieveCheckoutSession(
        createdSession?.id || "",
      );
      expect(retrievedSession).not.toBeNull();
      expect(retrievedSession?.id).toBe(createdSession?.id);
    });

    test("creates checkout session with intent metadata", async () => {
      await settings.update.stripe.secretKey("sk_test_mock");

      const listing = testListing({ maxQuantity: 5, unitPrice: 1000 });
      const session = await stripeApi.createCheckoutSession(
        checkoutIntent({
          email: "john@example.com",
          items: [lineFor(listing, 2)],
          name: "John Doe",
        }),
        "http://localhost:3000",
      );

      expect(session?.id).toMatch(/^cs_test_/u);
      expect(session?.url).toMatch(/^https:\/\/checkout\.stripe\.com\//u);
    });

    test("refunds payment with stripe-mock", async () => {
      await settings.update.stripe.secretKey("sk_test_mock");

      // stripe-mock accepts any payment_intent ID
      const refund = await stripeApi.refundCharge(
        stripeRefundRequest("pi_test_123", 100, "USD"),
      );

      expect(refund.kind).toBe("completed");
      if (refund.kind === "completed" && refund.proof.kind === "named_refund") {
        expect(refund.proof.refund.id).toMatch(/^re_/u);
      } else {
        throw new Error("Stripe did not name its completed refund");
      }
    });
  });

  describe("createCheckoutSession", () => {
    /** Stub `sessions.create` to resolve `session`, handing the spy to `run`. */
    const withCreateSpy = (
      client: Awaited<ReturnType<typeof stripeClient>>,
      session: ReturnType<typeof stripeCheckoutSession>,
      run: (
        getParams: () => StripeCheckoutSessionCreateParams,
      ) => Promise<void>,
    ): Promise<void> =>
      withMocks(
        () =>
          stub(client.checkout.sessions, "create", () =>
            Promise.resolve(session),
          ),
        async (createSpy) => {
          await run(() => {
            const params = createSpy.calls[0]?.args[0];
            if (!params) {
              throw new Error("Stripe checkout was not created");
            }
            return params;
          });
        },
      );

    test("returns null when stripe key not set", async () => {
      const result = await stripeApi.createCheckoutSession(
        checkoutIntent({
          email: "john@example.com",
          items: [checkoutItem({ name: "Test", slug: "test-listing" })],
          name: "John",
        }),
        "http://localhost",
      );
      expect(result).toBeNull();
    });

    const checkoutFailure = async (
      providerError: unknown,
    ): Promise<unknown> => {
      const client = await stripeClient();
      let result: Promise<unknown> = Promise.resolve();
      await withMocks(
        () =>
          stub(client.checkout.sessions, "create", () =>
            Promise.reject(providerError),
          ),
        async () => {
          result = stripeApi.createCheckoutSession(
            checkoutIntent(),
            "http://localhost",
          );
          await result.catch(() => undefined);
        },
      );
      return result;
    };

    test("closes Stripe API failures before they reach diagnostics", async () => {
      const privateMessage = "card for private.person@example.com was refused";
      const privateRequest = "req_private_123";
      const providerError = transportError.answered(
        providerDetail.stripe({
          code: "card_error",
          requestId: privateRequest,
          type: "card_error",
        }),
        402,
        privateMessage,
      );
      await expectClosedCheckoutFailure(
        checkoutFailure(providerError),
        { provider: "stripe", reason: "provider_error", statusCode: 402 },
        [privateMessage, privateRequest],
        providerError,
      );
    });

    test("closes Stripe connection failures", async () => {
      const providerError = transportError.unreachable(
        providerDetail.stripe(),
        "network_error",
      );
      await expectClosedCheckoutFailure(
        checkoutFailure(providerError),
        { provider: "stripe", reason: "network_error" },
        [providerError.message],
        providerError,
      );
    });

    test("closes malformed Stripe checkout responses", async () => {
      const privateMessage = "malformed body includes cs_private_123";
      const providerError = transportError.unusable(
        providerDetail.stripe(),
        502,
        privateMessage,
      );
      await expectClosedCheckoutFailure(
        checkoutFailure(providerError),
        { provider: "stripe", reason: "invalid_response", statusCode: 502 },
        [privateMessage],
        providerError,
      );
    });

    test("does not relabel an internal Stripe checkout failure", async () => {
      const applicationError = new Error("Stripe checkout mapper bug");
      await expectSameThrown(
        checkoutFailure(applicationError),
        applicationError,
      );
    });

    test("includes booking fee line item when fee is set", async () => {
      const { settings: s } = await import("#db/settings.ts");
      await s.update.bookingFee("5");
      const client = await stripeClient();

      await withCreateSpy(
        client,
        stripeCheckoutSession({
          id: "cs_fee",
          url: "https://checkout.stripe.com/fee",
        }),
        async (getParams) => {
          const listing = testListing({ unitPrice: 1000 });
          await stripeApi.createCheckoutSession(
            checkoutIntent({
              email: "jane@example.com",
              items: [lineFor(listing)],
              name: "Jane",
            }),
            "http://localhost:3000",
          );

          const params = getParams();
          const feeItem = params.line_items.find(
            (li) => li.price_data.product_data.name === "Booking fee",
          );
          const ticketItem = params.line_items.find((li) =>
            li.price_data.product_data.name.startsWith("Ticket:"),
          );
          expect(params.customer_email).toBe("jane@example.com");
          expect(ticketItem?.price_data.product_data.description).toBe(
            "Tickets (x1)",
          );
          expect(feeItem).toMatchObject({
            price_data: { unit_amount: 50 },
            quantity: 1,
          });
        },
      );
    });

    test("charges the deposit per ticket but the fee on the full order", async () => {
      const { settings: s } = await import("#db/settings.ts");
      await s.update.bookingFee("5");
      const client = await stripeClient();

      await withCreateSpy(
        client,
        stripeCheckoutSession({
          id: "cs_dep",
          url: "https://checkout.stripe.com/dep",
        }),
        async (getParams) => {
          const listing = testListing({ unitPrice: 1000 });
          await stripeApi.createCheckoutSession(
            checkoutIntent({
              email: "jane@example.com",
              items: [lineFor(listing, 2)],
              name: "Jane",
              // Public-default reservation charges a 10% deposit up front.
              reservationAmount: "10%",
            }),
            "http://localhost:3000",
          );

          const params = getParams();
          const ticketItem = params.line_items.find((li) =>
            li.price_data.product_data.name.startsWith("Ticket:"),
          );
          const feeItem = params.line_items.find(
            (li) => li.price_data.product_data.name === "Booking fee",
          );
          if (!ticketItem || !feeItem) {
            throw new Error("Stripe checkout line items were not created");
          }
          // Ticket line is charged the per-unit deposit (10% of £10.00 = £1.00).
          expect(ticketItem.price_data.unit_amount).toBe(100);
          expect(ticketItem.quantity).toBe(2);
          expect(ticketItem.price_data.product_data.description).toBe(
            "Tickets (x2)",
          );
          // Fee is still 5% of the full £20.00 order, not of the deposit.
          expect(feeItem.price_data.unit_amount).toBe(100);
          // Metadata records the FULL line price + the snapshot so the webhook
          // can re-derive the deposit and compute the outstanding balance. The
          // metadata holds only a token, so open the sealed order the way the
          // webhook does.
          if (!hasRequiredSessionMetadata(params.metadata)) {
            throw new Error("Stripe checkout metadata was incomplete");
          }
          const order = await readSessionOrder({
            id: "cs_deposit",
            metadata: extractSessionMetadata(params.metadata),
            provider: "stripe",
          });
          expect(order).toMatchObject({
            intent: {
              items: [{ e: listing.id, p: 2000, q: 2 }],
              reservationAmount: "10%",
            },
            status: "read",
          });
        },
      );
    });

    test("omits customer email when the checkout has no email", async () => {
      const client = await stripeClient();

      await withCreateSpy(
        client,
        stripeCheckoutSession({
          id: "cs_no_email",
          url: "https://checkout.stripe.com/no-email",
        }),
        async (getParams) => {
          await stripeApi.createCheckoutSession(
            checkoutIntent({
              email: "",
              items: [checkoutItem({ name: "No email", slug: "no-email" })],
              name: "No Email User",
            }),
            "http://localhost:3000",
          );

          const params = getParams();
          expect(params).not.toHaveProperty("customer_email");
        },
      );
    });
  });
});

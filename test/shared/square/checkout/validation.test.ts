import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { PaymentUserError } from "#payment/helpers.ts";
import { providerDetail, transportError } from "#payment/transport-error.ts";
import { squareApi } from "#shared/square/api.ts";
import type { CreatePaymentLinkInput } from "#shared/square/client.ts";
import {
  expectClosedCheckoutFailure,
  expectSameThrown,
} from "#test-utils/checkout-failure.ts";
import { checkoutIntent, checkoutItem } from "#test-utils/checkout-items.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  expectOrderLines,
  expectOrderMetadata,
} from "#test-utils/square/checkout-order.ts";
import {
  configureSquare,
  expectNoLink,
  linkResult,
  withSquareAnswer,
  withSquareClient,
} from "#test-utils/square/fixtures.ts";
import { describeSquare } from "#test-utils/square/harness.ts";

describeSquare(() => {
  describe("createPaymentLink request handling", () => {
    it("returns null when access token not set", async () => {
      await expectNoLink(
        checkoutIntent({
          items: [
            checkoutItem({ name: "Listing 1" }),
            checkoutItem({
              listingId: 2,
              name: "Listing 2",
              quantity: 2,
              slug: "listing-2",
              unitPrice: 500,
            }),
          ],
          name: "John Doe",
        }),
      );
    });

    it("returns null when location ID not configured", async () => {
      await configureSquare();
      await expectNoLink(
        checkoutIntent({
          items: [checkoutItem({ name: "Listing 1" })],
          name: "John Doe",
        }),
      );
    });

    it("refuses a created link that names no order", async () => {
      await configureSquare({ locationId: "L_multi_loc" });
      await expectClosedCheckoutFailure(
        withSquareAnswer(
          { payment_link: { url: "https://square.link/multi" } },
          () =>
            squareApi.createPaymentLink(
              checkoutIntent({
                email: "bob@example.com",
                items: [checkoutItem({ name: "Listing 1" })],
                name: "Bob Missing",
              }),
            ),
        ),
        { provider: "square", reason: "invalid_response" },
      );
    });

    it("constructs correct SDK call with multiple line items", async () => {
      await configureSquare({ locationId: "L_multi_loc" });
      await withSquareClient(
        {
          checkoutCreate: () =>
            Promise.resolve({
              createdAt: "2026-09-29T12:00:00Z",
              linkId: "link_multi",
              orderId: "order_multi",
              url: "https://square.link/multi",
            }),
        },
        async ({ checkoutCreate }) => {
          const result = await withRequestContext(
            () =>
              squareApi.createPaymentLink(
                checkoutIntent({
                  email: "alice@example.com",
                  items: [
                    checkoutItem({
                      listingId: 10,
                      name: "Workshop A",
                      quantity: 2,
                      slug: "workshop-a",
                      unitPrice: 1500,
                    }),
                    checkoutItem({
                      listingId: 20,
                      name: "Gala Dinner",
                      quantity: 1,
                      slug: "gala-dinner",
                      unitPrice: 3000,
                    }),
                  ],
                  name: "Alice Wonder",
                  phone: "555-1111",
                }),
              ),
            { baseUrl: "https://tickets.example.com" },
          );

          expect(result).not.toBeNull();
          expect(result!.orderId).toBe("order_multi");
          expect(result!.url).toBe("https://square.link/multi");

          const args = checkoutCreate.calls[0]
            ?.args[0] as CreatePaymentLinkInput;

          // Verify multiple line items
          expectOrderLines(args.order, [
            {
              amount: 1500,
              name: "Item: Workshop A",
              note: "Items (x2)",
              quantity: "2",
            },
            {
              amount: 3000,
              name: "Item: Gala Dinner",
              note: "Items (x1)",
              quantity: "1",
            },
          ]);
          await expectOrderMetadata(args.order, {
            email: "alice@example.com",
            items: [
              { e: 10, p: 3000, q: 2 },
              { e: 20, p: 3000, q: 1 },
            ],
            name: "Alice Wonder",
            phone: "555-1111",
          });

          // Verify location and checkout options
          expect(args.order.locationId).toBe("L_multi_loc");
          expect(args.checkoutOptions.redirectUrl).toBe(
            "https://tickets.example.com/payment/success",
          );
          expect(args.prePopulatedData.buyerEmail).toBe("alice@example.com");
          expect(args.prePopulatedData.buyerPhoneNumber).toBe("+5551111");
        },
      );
    });

    it("takes an order too large for Square's metadata, because the metadata holds only a token", async () => {
      await configureSquare({ locationId: "L_multi_loc" });
      await withSquareClient(
        linkResult("order_big", "https://square.link/big"),
        async ({ checkoutCreate }) => {
          const items = Array.from({ length: 30 }, (_, i) =>
            checkoutItem({
              listingId: i + 1,
              name: `Listing ${i + 1}`,
              slug: `listing-${i + 1}`,
            }),
          );

          await squareApi.createPaymentLink(
            checkoutIntent({
              email: "alice@example.com",
              items,
              name: "Alice",
            }),
          );

          const { order } = checkoutCreate.calls[0]!
            .args[0] as CreatePaymentLinkInput;
          expect(Object.keys(order.metadata).toSorted()).toEqual([
            "_origin",
            "bundle",
            "listing",
            "price_proof",
          ]);
        },
      );
    });
  });

  describe("createPaymentLink with validation errors", () => {
    const validationIntent = checkoutIntent({
      items: [checkoutItem({ name: "Test Listing" })],
      phone: "bad-phone",
    });

    const squareError = (invalidField: "email" | "phone") =>
      transportError.answered(providerDetail.square(invalidField), 400);

    /** Configure credentials, then fail the checkout with the given error. */
    const failingCheckout = async (
      sdkError: Error,
      body: () => Promise<void>,
    ) => {
      await configureSquare({ locationId: "L_loc_456" });
      await withSquareClient(
        { checkoutCreate: () => Promise.reject(sdkError) },
        body,
      );
    };

    const makeLink = () => squareApi.createPaymentLink(validationIntent);

    /** The SDK error should surface as a PaymentUserError with the exact
     * user-facing message built from the label (so a mutated label is caught). */
    const expectUserError = (sdkError: Error, hint: string) =>
      failingCheckout(sdkError, async () => {
        try {
          await makeLink();
          expect(true).toBe(false); // should not reach here
        } catch (err) {
          expect(err instanceof PaymentUserError).toBe(true);
          expect((err as PaymentUserError).message).toBe(
            `The payment processor rejected the ${hint} as invalid. Please correct it and try again.`,
          );
        }
      });

    /** An application error keeps its identity at the checkout boundary. */
    const expectCheckoutFailure = (sdkError: Error) =>
      failingCheckout(sdkError, async () => {
        await expectSameThrown(makeLink(), sdkError);
      });

    /** A recognised provider error crosses only as closed facts. */
    const expectProviderFailure = (
      providerError: Error,
      reason: "network_error" | "provider_error",
      statusCode?: number,
    ) =>
      failingCheckout(providerError, async () => {
        await expectClosedCheckoutFailure(
          makeLink(),
          { provider: "square", reason, statusCode },
          [],
          providerError,
        );
      });

    it("throws PaymentUserError for invalid phone number", async () => {
      await expectUserError(squareError("phone"), "phone number");
    });

    it("throws PaymentUserError for invalid email address", async () => {
      await expectUserError(squareError("email"), "email address");
    });

    it("propagates non-user-facing API errors", async () => {
      await expectCheckoutFailure(new Error("Square server failure"));
    });

    it("propagates validation errors for unknown fields", async () => {
      await expectCheckoutFailure(new Error("Square rejected another field"));
    });

    it("propagates ordinary network errors", async () => {
      await expectCheckoutFailure(new Error("Network timeout"));
    });

    it("does not trust body-shaped messages from another error type", async () => {
      await expectCheckoutFailure(
        new Error(
          'Status code: 400 Body: { "errors": [{ "category": "INVALID_REQUEST_ERROR", "code": "INVALID_PHONE_NUMBER", "field": "pre_populated_data.buyer_phone_number" }] }',
        ),
      );
    });

    it("closes a Square API error without a user-facing field", async () => {
      await expectProviderFailure(
        transportError.answered(providerDetail.square(), 400),
        "provider_error",
        400,
      );
    });

    it("closes a Square connection error", async () => {
      await expectProviderFailure(
        transportError.unreachable(providerDetail.square(), "network_error"),
        "network_error",
      );
    });

    it("closes a malformed Square provider response", async () => {
      const providerError = transportError.unusable(providerDetail.square());
      await failingCheckout(providerError, async () => {
        await expectClosedCheckoutFailure(
          makeLink(),
          { provider: "square", reason: "invalid_response" },
          [],
          providerError,
        );
      });
    });
  });
});

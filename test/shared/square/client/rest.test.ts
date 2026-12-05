import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it as test } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { ProviderTransportError } from "#payment/transport-error.ts";
import { squareApi } from "#shared/square/api.ts";
import {
  type FetchCall,
  installMockFetch,
  jsonResponse,
} from "#test/shared/square/mock-fetch.ts";
import { describeSquare } from "#test-utils/square/harness.ts";

describeSquare(() => {
  describe("Square REST client transport", () => {
    let originalFetch: typeof globalThis.fetch;
    let mockFetch: { calls: FetchCall[] };

    beforeEach(async () => {
      originalFetch = globalThis.fetch;
      await settings.update.square.accessToken("EAAAl_rest_test");
      await settings.update.square.sandbox(true);
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    test("sends correct headers and snake_case body for payment link creation", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            payment_link: {
              created_at: "2026-09-29T12:00:00Z",
              id: "plink_rest",
              long_url: "https://checkout.square.site/rest",
              order_id: "ord_rest",
              url: "https://square.link/rest",
            },
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      const result = await client!.checkout.paymentLinks.create({
        checkoutOptions: { redirectUrl: "https://example.com/success" },
        idempotencyKey: "idem-rest",
        order: {
          lineItems: [
            {
              basePriceMoney: { amount: BigInt(2500), currency: "GBP" },
              name: "Item: Show",
              note: "Items (x2)",
              quantity: "2",
            },
          ],
          locationId: "L_rest",
          metadata: { items: '[{"e":1,"q":2,"p":0}]', name: "Test" },
        },
        prePopulatedData: {
          buyerEmail: "test@test.com",
          buyerPhoneNumber: "+44123",
        },
      });

      // Response prefers long_url (checkout.square.site) over short url (square.link)
      expect(result).toEqual({
        createdAt: "2026-09-29T12:00:00Z",
        linkId: "plink_rest",
        orderId: "ord_rest",
        url: "https://checkout.square.site/rest",
      });

      // Request verification
      const [url, opts] = mockFetch.calls[0]!.args;
      expect(url).toBe(
        "https://connect.squareupsandbox.com/v2/online-checkout/payment-links",
      );
      expect(opts.method).toBe("POST");
      expect(opts.headers!.Authorization).toBe("Bearer EAAAl_rest_test");
      expect(opts.headers?.["Square-Version"]).toBe("2025-01-23");

      const body = JSON.parse(opts.body!);
      expect(body.idempotency_key).toBe("idem-rest");
      expect(body.order.location_id).toBe("L_rest");
      expect(body.order.line_items[0].base_price_money.amount).toBe(2500);
      expect(body.order.line_items[0].base_price_money.currency).toBe("GBP");
      expect(body.order.metadata.items).toBe('[{"e":1,"q":2,"p":0}]');
      expect(body.checkout_options.redirect_url).toBe(
        "https://example.com/success",
      );
      expect(body.pre_populated_data.buyer_email).toBe("test@test.com");
      expect(body.pre_populated_data.buyer_phone_number).toBe("+44123");
    });

    test("ends a payment link through the whole client", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              JSON.stringify({
                cancelled_order_id: "ord_rest",
                id: "plink_rest",
              }),
            ),
        }),
      );

      const answer = await squareApi.endLink("plink_rest");

      // The whole answer comes back, because the classifier reads the
      // status and the refusal words itself.
      expect(answer.status).toBe(200);
      assertStringIncludes(answer.text, "ord_rest");
      const [url, opts] = mockFetch.calls[0]!.args;
      expect(url).toBe(
        "https://connect.squareupsandbox.com/v2/online-checkout/payment-links/plink_rest",
      );
      expect(opts.method).toBe("DELETE");
      expect(opts.headers!.Authorization).toBe("Bearer EAAAl_rest_test");
    });

    // A blank long address is a broken answer, not a reason to send the buyer
    // to the short one: the two name different pages, and Square fills both in
    // when it creates a link at all.
    test("refuses a payment link whose long address is blank", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            payment_link: {
              long_url: "",
              order_id: "ord_short",
              url: "https://square.link/short",
            },
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      await expect(
        client!.checkout.paymentLinks.create({
          checkoutOptions: { redirectUrl: "https://example.com" },
          idempotencyKey: "idem-short",
          order: {
            lineItems: [
              {
                basePriceMoney: { amount: BigInt(100), currency: "GBP" },
                name: "T",
                note: "T",
                quantity: "1",
              },
            ],
            locationId: "L_rest",
            metadata: {},
          },
          prePopulatedData: { buyerEmail: "a@b.com" },
        }),
      ).rejects.toBeInstanceOf(ProviderTransportError);
    });

    test("omits buyer_phone_number from request when not provided", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            payment_link: {
              created_at: "2026-09-29T12:00:00Z",
              id: "plink_2",
              order_id: "ord_2",
              url: "https://square.link/2",
            },
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      await client!.checkout.paymentLinks.create({
        checkoutOptions: { redirectUrl: "https://example.com" },
        idempotencyKey: "idem-2",
        order: {
          lineItems: [
            {
              basePriceMoney: { amount: BigInt(100), currency: "GBP" },
              name: "T",
              note: "T",
              quantity: "1",
            },
          ],
          locationId: "L_test",
          metadata: {},
        },
        prePopulatedData: { buyerEmail: "a@b.com" },
      });

      const body = JSON.parse(mockFetch.calls[0]!.args[1].body as string);
      expect(body.pre_populated_data.buyer_phone_number).toStrictEqual(
        undefined,
      );
    });

    test("refuses an answer that names no payment link", async () => {
      mockFetch = installMockFetch(() => Promise.resolve(jsonResponse({})));

      const client = await squareApi.getSquareClient();
      await expect(
        client!.checkout.paymentLinks.create({
          checkoutOptions: { redirectUrl: "https://example.com" },
          idempotencyKey: "idem-3",
          order: { lineItems: [], locationId: "L", metadata: {} },
          prePopulatedData: { buyerEmail: "a@b.com" },
        }),
      ).rejects.toBeInstanceOf(ProviderTransportError);
    });

    test("orders.get fetches correct URL and maps response to camelCase", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            order: {
              id: "ord_100",
              metadata: { items: '[{"e":5,"q":1,"p":0}]' },
              state: "COMPLETED",
              tenders: [
                { id: "t_1", payment_id: "pay_1" },
                { id: "t_2", payment_id: null },
              ],
              total_money: { amount: 5000, currency: "GBP" },
            },
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      const result = await client!.orders.get({ orderId: "ord_100" });

      expect(mockFetch.calls[0]!.args[0]).toBe(
        "https://connect.squareupsandbox.com/v2/orders/ord_100",
      );
      expect(result.order!.id).toBe("ord_100");
      expect(result.order!.metadata!.items).toBe('[{"e":5,"q":1,"p":0}]');
      expect(result.order?.tenders?.[0]?.paymentId).toBe("pay_1");
      expect(result.order!.tenders![1]!.paymentId).toStrictEqual(undefined);
      expect(result.order!.state).toBe("COMPLETED");
      expect(result.order!.totalMoney!.amount).toBe(BigInt(5000));
      expect(result.order!.totalMoney!.currency).toBe("GBP");
    });

    test("orders.get handles missing total_money", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            order: { id: "ord_no_total", metadata: {}, state: "OPEN" },
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      const result = await client!.orders.get({ orderId: "ord_no_total" });
      expect(result.order!.id).toBe("ord_no_total");
      expect(result.order!.totalMoney).toEqual({
        amount: null,
        currency: null,
      });
    });

    test("orders.get returns null order when API returns none", async () => {
      mockFetch = installMockFetch(() => Promise.resolve(jsonResponse({})));

      const client = await squareApi.getSquareClient();
      const result = await client!.orders.get({ orderId: "missing" });
      expect(result.order).toBeNull();
    });

    test("payments.get maps response with BigInt amounts", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            payment: {
              amount_money: { amount: 3000, currency: "GBP" },
              id: "pay_1",
              order_id: "ord_1",
              refunded_money: { amount: 1000, currency: "GBP" },
              status: "COMPLETED",
            },
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      const result = await client!.payments.get({ paymentId: "pay_1" });

      expect(mockFetch.calls[0]!.args[0]).toBe(
        "https://connect.squareupsandbox.com/v2/payments/pay_1",
      );
      expect(result.payment!.id).toBe("pay_1");
      expect(result.payment!.orderId).toBe("ord_1");
      expect(result.payment!.amountMoney!.amount).toBe(BigInt(3000));
      expect(result.payment!.refundedMoney!.amount).toBe(BigInt(1000));
    });

    test("payments.get handles missing amount_money", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            payment: {
              id: "pay_no_amount",
              order_id: "ord_x",
              status: "PENDING",
            },
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      const result = await client!.payments.get({ paymentId: "pay_no_amount" });
      expect(result.payment!.id).toBe("pay_no_amount");
      expect(result.payment!.amountMoney).toStrictEqual(undefined);
    });

    test("payments.get handles missing refunded_money", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            payment: {
              amount_money: { amount: 2000, currency: "GBP" },
              id: "pay_2",
              order_id: "ord_2",
              status: "COMPLETED",
            },
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      const result = await client!.payments.get({ paymentId: "pay_2" });
      expect(result.payment!.amountMoney!.amount).toBe(BigInt(2000));
      expect(result.payment!.refundedMoney).toStrictEqual(undefined);
    });

    test("payments.get preserves a success response with no payment", async () => {
      mockFetch = installMockFetch(() => Promise.resolve(jsonResponse({})));

      const client = await squareApi.getSquareClient();
      const result = await client!.payments.get({ paymentId: "missing" });
      expect(result.payment).toBeNull();
    });

    test("locations.list sends GET to /v2/locations", async () => {
      mockFetch = installMockFetch(() =>
        Promise.resolve(
          jsonResponse({
            locations: [
              { id: "L_1", name: "Main", status: "ACTIVE" },
              { id: "L_2", name: "Branch", status: "INACTIVE" },
            ],
          }),
        ),
      );

      const client = await squareApi.getSquareClient();
      const result = await client!.locations.list();

      expect(mockFetch.calls[0]!.args[0]).toBe(
        "https://connect.squareupsandbox.com/v2/locations",
      );
      expect(result.locations).toHaveLength(2);
      expect(result.locations?.[0]?.id).toBe("L_1");
      expect(result.locations?.[0]?.name).toBe("Main");
      expect(result.locations?.[1]?.status).toBe("INACTIVE");
    });

    test("uses production URL when sandbox is disabled", async () => {
      squareApi.resetSquareClient();
      await settings.update.square.sandbox(false);
      mockFetch = installMockFetch(() => Promise.resolve(jsonResponse({})));

      const client = await squareApi.getSquareClient();
      await client!.orders.get({ orderId: "test" });

      assertStringIncludes(mockFetch.calls[0]!.args[0], "connect.squareup.com");
    });
  });
});

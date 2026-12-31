import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { settings } from "#db/settings.ts";
import type { CheckoutIntent } from "#payment/index.ts";
import { providerDetail, transportError } from "#payment/transport-error.ts";
import {
  CHECKOUT_EXPIRY_MARGIN_S,
  checkoutExpiry,
  detectStripeKeyMode,
  isoFromUnixSeconds,
  stripeApi,
} from "#shared/stripe/index.ts";
import { checkoutIntent, checkoutItem } from "#test-utils/checkout-items.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { stripeClient } from "#test-utils/stripe/fixtures.ts";
import { describeStripe } from "#test-utils/stripe/harness.ts";
import { stripeCheckoutSession } from "#test-utils/stripe/payloads.ts";

describe("Stripe payment operations", () => {
  it("detects test and live secret keys", () => {
    expect(detectStripeKeyMode("sk_test_example")).toBe("test");
    expect(detectStripeKeyMode("sk_live_example")).toBe("live");
    expect(detectStripeKeyMode("rk_test_example")).toBeNull();
  });

  it("converts Unix seconds to an ISO timestamp", () => {
    expect(isoFromUnixSeconds(1)).toBe("1970-01-01T00:00:01.000Z");
    expect(isoFromUnixSeconds("1")).toBe(undefined);
  });

  it("a session expiry is the window plus the latency margin", () => {
    expect(checkoutExpiry(1_000, 60)).toBe(
      1_000 + 60 * 60 + CHECKOUT_EXPIRY_MARGIN_S,
    );
  });

  it("a session expiry never passes Stripe's 24-hour ceiling", () => {
    expect(checkoutExpiry(1_000, 24 * 60)).toBe(1_000 + 24 * 60 * 60);
  });
});
describeStripe("what Stripe is asked to charge for", () => {
  const createdWith = async (
    intent: CheckoutIntent,
  ): Promise<Record<string, unknown>> => {
    await settings.update.stripe.secretKey("sk_test_mock");
    const client = await stripeClient();
    let params: Record<string, unknown> = {};
    await withMocks(
      () =>
        stub(client.checkout.sessions, "create", (sent: unknown) => {
          params = sent as Record<string, unknown>;
          return Promise.resolve(
            stripeCheckoutSession({
              id: "cs_created",
              url: "https://stripe.example/checkout",
            }),
          );
        }),
      async () => {
        await stripeApi.createCheckoutSession(intent, "http://localhost:3000");
      },
    );
    return params;
  };

  const describedAs = (params: Record<string, unknown>): string => {
    const [line] = params.line_items as [
      { price_data: { product_data: { description: string } } },
    ];
    return line.price_data.product_data.description;
  };

  it("says how many tickets one line buys when it buys several", async () => {
    expect(
      describedAs(
        await createdWith(
          checkoutIntent({ items: [checkoutItem({ quantity: 3 })] }),
        ),
      ),
    ).toBe("Items (x3)");
  });

  it("labels a one-ticket line with the same count", async () => {
    expect(
      describedAs(
        await createdWith(
          checkoutIntent({ items: [checkoutItem({ quantity: 1 })] }),
        ),
      ),
    ).toBe("Items (x1)");
  });

  it("names a site plan line by its plan, not its ticket count", async () => {
    const params = await createdWith(
      checkoutIntent({
        items: [
          checkoutItem({
            name: "(1 Month)",
            purchaseUnit: { kind: "months", monthsPerUnit: 1 },
            quantity: 3,
          }),
        ],
      }),
    );
    const [line] = params.line_items as [
      { price_data: { product_data: { description: string; name: string } } },
    ];
    expect(line.price_data.product_data.name).toBe("Site plan: (1 Month)");
    expect(line.price_data.product_data.description).toBe("1 month");
  });

  it("describes a multi-month plan's term in months", async () => {
    expect(
      describedAs(
        await createdWith(
          checkoutIntent({
            items: [
              checkoutItem({
                name: "(3 Months)",
                purchaseUnit: { kind: "months", monthsPerUnit: 3 },
              }),
            ],
          }),
        ),
      ),
    ).toBe("3 months");
  });

  it("sends the buyer's email so Stripe can receipt them", async () => {
    const params = await createdWith(
      checkoutIntent({ email: "buyer@example.com" }),
    );
    expect(params.customer_email).toBe("buyer@example.com");
  });

  it("sends no email field at all when the buyer gave none", async () => {
    // Stripe rejects an empty customer_email, so the field must be absent.
    const params = await createdWith(checkoutIntent({ email: "" }));
    expect("customer_email" in params).toBe(false);
  });

  it("ends the checkout one window from now, so Stripe closes its own page", async () => {
    const { CHECKOUT_WINDOW_MINUTES } = await import("#shared/limits.ts");
    const params = await createdWith(checkoutIntent());
    const expiresAt = params.expires_at as number;
    expect(expiresAt).toBeGreaterThan(Date.now() / 1000 + 60);
    expect(expiresAt).toBeLessThanOrEqual(
      Date.now() / 1000 +
        CHECKOUT_WINDOW_MINUTES * 60 +
        CHECKOUT_EXPIRY_MARGIN_S +
        5,
    );
  });
});
describeStripe("reading back a checkout Stripe will not show us", () => {
  const readFailing = async (rejection: unknown): Promise<unknown> => {
    await settings.update.stripe.secretKey("sk_test_mock");
    const client = await stripeClient();
    let thrown: unknown;
    await withMocks(
      () =>
        stub(client.checkout.sessions, "retrieve", () =>
          Promise.reject(rejection),
        ),
      async () => {
        try {
          await stripeApi.retrieveCheckoutSession("cs_gone");
        } catch (error) {
          thrown = error;
        }
      },
    );
    return thrown;
  };

  it("reads a checkout Stripe says is gone as simply absent", async () => {
    expect(
      await readFailing(transportError.answered(providerDetail.stripe(), 404)),
    ).toStrictEqual(undefined);
  });

  it("names why a checkout could not be read, in closed words", async () => {
    const error = await readFailing(
      transportError.answered(providerDetail.stripe(), 500),
    );
    expect((error as Error).name).toBe("StripeCheckoutReadError");
    expect((error as Error).message).toBe(
      "Stripe checkout could not be read (unavailable:provider_error)",
    );
  });

  it("says a failure Stripe does not own was unexpected", async () => {
    // A bug of ours reaching here has no provider meaning to report.
    const error = await readFailing(new RangeError("a bug of ours"));
    expect((error as Error).name).toBe("StripeCheckoutReadError");
    expect((error as Error).message).toBe(
      "Stripe checkout could not be read (unexpected_failure)",
    );
  });
});

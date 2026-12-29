import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  subscriptionCheckoutError,
  subscriptionItemOrNull,
  subscriptionOrderError,
} from "#features/subscriptions/checkout-rules.ts";
import { t } from "#i18n";
import type { CheckoutIntent } from "#shared/payments.ts";
import { checkoutIntent, checkoutItem } from "#test-utils/checkout-items.ts";

const monthly = checkoutItem({
  listingId: 7,
  recurring: { interval: "month", price: 500 },
});
const ordinary = checkoutItem({ listingId: 2 });

const stripeError = (overrides: Partial<CheckoutIntent>): string | null =>
  subscriptionCheckoutError("stripe", checkoutIntent(overrides));

describe("subscription checkout rules", () => {
  it("finds the subscription line of an order", () => {
    expect(
      subscriptionItemOrNull(checkoutIntent({ items: [ordinary, monthly] })),
    ).toBe(monthly);
  });

  it("finds no subscription line in an ordinary order", () => {
    expect(
      subscriptionItemOrNull(checkoutIntent({ items: [ordinary] })),
    ).toBeNull();
  });

  it("lets an ordinary order through on any provider", () => {
    expect(
      subscriptionCheckoutError(
        "square",
        checkoutIntent({ items: [ordinary] }),
      ),
    ).toBeNull();
  });

  it("lets one subscription line through on Stripe, beside other tickets", () => {
    expect(stripeError({ items: [ordinary, monthly] })).toBeNull();
    expect(
      stripeError({
        allocations: [{ childId: 2, parentId: 7, qty: 1 }],
        items: [monthly, ordinary],
      }),
    ).toBeNull();
  });

  it("refuses a subscription on any provider but Stripe", () => {
    for (const provider of ["square", "sumup"] as const) {
      expect(
        subscriptionCheckoutError(
          provider,
          checkoutIntent({ items: [monthly] }),
        ),
      ).toBe(t("payment.error.subscription_needs_stripe"));
    }
  });

  it("refuses a subscription that is not booked on its own", () => {
    const onItsOwn = t("payment.error.subscription_on_its_own");
    const yearly = checkoutItem({
      listingId: 8,
      recurring: { interval: "year", price: 900 },
    });
    expect(stripeError({ items: [monthly, yearly] })).toBe(onItsOwn);
    expect(stripeError({ items: [{ ...monthly, packageGroupId: 3 }] })).toBe(
      onItsOwn,
    );
    expect(
      stripeError({
        allocations: [{ childId: 7, parentId: 2, qty: 1 }],
        items: [ordinary, monthly],
      }),
    ).toBe(onItsOwn);
  });

  it("lets a deposit pay the first payment of a subscription", () => {
    expect(stripeError({ items: [monthly], reservationAmount: "100" })).toBe(
      null,
    );
  });

  it("refuses a subscription on a site that takes no payment", () => {
    expect(
      subscriptionCheckoutError(null, checkoutIntent({ items: [monthly] })),
    ).toBe(t("payment.error.subscription_needs_stripe"));
  });
});

describe("subscription order rules", () => {
  const orderError = (items: CheckoutIntent["items"], total: number) =>
    subscriptionOrderError("stripe", checkoutIntent({ items }), total);

  it("lets an ordinary order book free or paid", () => {
    expect([orderError([ordinary], 0), orderError([ordinary], 100)]).toEqual([
      null,
      null,
    ]);
  });

  it("lets a subscription order book through a checkout with money to take", () => {
    expect(orderError([monthly], 1000)).toBeNull();
  });

  it("refuses a subscription order with nothing to pay today", () => {
    expect(orderError([monthly], 0)).toBe(t("payment.error.subscription_free"));
  });

  it("gives the checkout refusal before the free one", () => {
    expect(
      subscriptionOrderError(null, checkoutIntent({ items: [monthly] }), 0),
    ).toBe(t("payment.error.subscription_needs_stripe"));
  });
});

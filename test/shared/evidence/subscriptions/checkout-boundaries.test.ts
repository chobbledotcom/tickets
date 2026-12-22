// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  checkoutCases,
  observeCheckout,
} from "#test/shared/evidence/fixtures/subscriptions/checkout-provider.ts";
import { observePlans } from "#test/shared/evidence/fixtures/subscriptions/checkout-storage.ts";

const example = requireValue(checkoutCases()[0], "Missing first checkout");

describe("subscription checkout replies", () => {
  it("refuses a subscription for a listing outside the order", async () => {
    await expect(
      withSubscriptionDb(async () => {
        const { start } = await observeCheckout(example, {
          subscription: { listingId: 999999 },
        });
        return observePlans(example, start);
      }),
    ).rejects.toThrow(
      "Subscription sub_model_1 names listing 999999, which the order does not book on its own",
    );
  });

  it("another invoice cannot replace the session invoice", async () => {
    await expect(
      withSubscriptionDb(() =>
        observeCheckout(example, { invoiceId: "in_not_the_session_invoice" }),
      ),
    ).rejects.toThrow(
      'Stripe invoice in_first_1 could not be read: {"reason":"mismatched_id","status":"invalid"}',
    );
  });

  it("reads the subscription the session names and refuses a different reply", async () => {
    await expect(
      withSubscriptionDb(() =>
        observeCheckout(example, { sessionSubscription: "sub_wrong_selected" }),
      ),
    ).rejects.toThrow(
      'Stripe subscription sub_wrong_selected could not be read: {"reason":"mismatched_id","status":"invalid"}',
    );
  });

  it("keeps the price Stripe confirmed, not the price the site requested", async () => {
    const { request, plans } = await withSubscriptionDb(async () => {
      const { request, start } = await observeCheckout(example, {
        subscription: { amount: 1201 },
      });
      return { plans: await observePlans(example, start), request };
    });
    expect(request.recurringAmount).toBe(1002);
    for (const rows of [plans.stored, plans.edited]) {
      expect(
        rows.map((row) => [row.id, row.subscriptionId, row.recurringPrice]),
      ).toEqual([
        [100, "sub_other_1", 333],
        [101, "", 0],
        [102, "", 0],
        [103, "", 0],
        [104, "", 0],
        [105, "sub_model_1", 1201],
      ]);
    }
  });
});

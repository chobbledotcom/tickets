// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { readRows } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { faultedScenarioFacts } from "#scripts/verify-models/subscriptions/cancellation-support.ts";
import {
  MODEL_TIME,
  paidInvoice,
  providerSubscription,
  seedBooking,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";

describe("subscription model fixtures", () => {
  for (const interval of ["week", "month", "year"] as const) {
    it(`keeps the supplied ${interval} subscription facts`, () => {
      expect(
        providerSubscription({
          amount: 925,
          id: "sub_fixture",
          interval,
          listingId: 42,
          status: "canceled",
        }),
      ).toEqual({
        id: "sub_fixture",
        items: {
          data: [
            {
              price: { recurring: { interval }, unit_amount: 925 },
              quantity: 1,
            },
          ],
        },
        metadata: { listing_id: "42" },
        status: "canceled",
      });
    });
  }

  it("keeps the invoice defaults, model time, and supplied amount", () => {
    for (const amount of [undefined, 0, 925]) {
      expect(paidInvoice("in_fixture", amount)).toEqual({
        amount_paid: amount ?? 600,
        billing_reason: "subscription_cycle",
        currency: "gbp",
        id: "in_fixture",
        status_transitions: { paid_at: Date.parse(MODEL_TIME) / 1000 },
      });
    }
  });

  it("seeds ordinary and subscribed rows on the same attendee and listing", async () => {
    await withSubscriptionDb(async () => {
      await seedBooking({ attendeeId: 7, id: 11, listingId: 23, quantity: 2 });
      await seedBooking({
        attendeeId: 7,
        id: 12,
        listingId: 23,
        plan: {
          amount: 925,
          id: "sub_fixture",
          interval: "year",
          status: "canceled",
          tax: 125,
        },
        quantity: 0,
      });
      const rows = await readRows(
        from(tables.listing_attendees)
          .sortedBy("id")
          .pick(
            "id",
            "attendeeId",
            "listingId",
            "quantity",
            "recurringPrice",
            "recurringTax",
            "recurringInterval",
            "subscriptionId",
            "subscriptionStatus",
          ),
      );
      expect(rows).toEqual([
        {
          attendeeId: 7,
          id: 11,
          listingId: 23,
          quantity: 2,
          recurringInterval: "",
          recurringPrice: 0,
          recurringTax: 0,
          subscriptionId: "",
          subscriptionStatus: "",
        },
        {
          attendeeId: 7,
          id: 12,
          listingId: 23,
          quantity: 0,
          recurringInterval: "year",
          recurringPrice: 925,
          recurringTax: 125,
          subscriptionId: "sub_fixture",
          subscriptionStatus: "canceled",
        },
      ]);
    });
  });

  it("rejects a fault whose target scenario produced no clean facts", async () => {
    const produce = faultedScenarioFacts(
      "demo",
      [{ scenario: "first" }, { scenario: "second" }, { scenario: "third" }],
      { "wrong-owner-subscription-read": "second" },
      (sample, fault) =>
        Promise.resolve(
          sample.scenario === "second" && fault === "none"
            ? []
            : [{ fault, scenario: sample.scenario }],
        ),
    );

    await expect(produce("wrong-owner-subscription-read")).rejects.toThrow(
      "Missing clean demo fact for scenario: second",
    );
  });
});

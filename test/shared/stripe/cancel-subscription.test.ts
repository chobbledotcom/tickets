import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { stripeApi } from "#shared/stripe/index.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stripeClient } from "#test-utils/stripe/fixtures.ts";
import { stripeSubscription } from "#test-utils/stripe/payloads.ts";

describeWithEnv("Stripe subscription cancel", { db: true }, () => {
  it("asks Stripe to cancel the subscription and reads its answer", async () => {
    const ended = stripeSubscription({ id: "sub_1", status: "canceled" });
    const client = await stripeClient();
    using cancel = stub(client.subscriptions, "cancel", () =>
      Promise.resolve(ended),
    );
    expect(await stripeApi.cancelSubscription("sub_1")).toEqual({
      resource: ended,
      status: "found",
    });
    expect(cancel.calls.map((call) => call.args)).toEqual([["sub_1"]]);
  });
});

/** The Stripe order must survive the longest checkout and retry windows. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { runDatabasePruning } from "#db/prune.ts";
import {
  checkoutListingId,
  deliver,
  deliverSubscriptionCheckoutWebhook,
  expectActions,
  observedSubscription,
  sealedCheckoutMetadata,
  startedCheckout,
  stubSubscriptionCheckoutWebhook,
  withCheckoutActions,
} from "#test/integration/server/webhooks/subscription-refund-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupStripe } from "#test-utils/settings.ts";

const ORDER = { email: "pat@example.com", items: '[{"e":1,"p":500,"q":1}]' };

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest Stripe checkout of 1 day, the 3 days of retries, and 1 day
 * of margin, so a retry at the edge does not race the prune. */
const KEPT_MS = 5 * DAY_MS;

describeWithEnv("pruning checkout bundles", { db: true }, () => {
  test("keeps the order through the longest Stripe retry window and a day of margin, then prunes it", async () => {
    using clock = new FakeTime();
    const token = await sealCheckoutBundle(ORDER);

    clock.now += KEPT_MS;
    await runDatabasePruning();
    expect(await openCheckoutBundle(token)).toEqual({
      record: ORDER,
      status: "opened",
    });

    clock.now += 1;
    await runDatabasePruning();

    expect(await openCheckoutBundle(token)).toEqual({ status: "missing" });
  });

  test("keeps a Square order through retries measured from the created link", async () => {
    using clock = new FakeTime();
    const token = await sealCheckoutBundle(ORDER);
    clock.now += 1_000;
    await linkCheckoutBundleToSession(token, "square-order");

    clock.now += 183 * DAY_MS;
    await runDatabasePruning();
    expect(await openCheckoutBundle(token)).toEqual({
      record: ORDER,
      status: "opened",
    });

    clock.now += 1;
    await runDatabasePruning();
    expect(await openCheckoutBundle(token)).toEqual({ status: "missing" });
  });

  test("resumes a subscription refund after scheduled cleanup takes the order", async () => {
    await setupStripe();
    const listingId = await checkoutListingId({ maxAttendees: 1 });
    using clock = new FakeTime();
    const started = startedCheckout(listingId);
    const metadata = await sealedCheckoutMetadata(listingId);
    started.session.metadata = metadata;
    started.session.created = Math.floor(clock.now / 1000);
    using _verify = await stubSubscriptionCheckoutWebhook(started);

    let canEnd = false;
    await withCheckoutActions(
      started,
      (id) =>
        Promise.resolve(
          observedSubscription(id, canEnd ? "canceled" : "trialing"),
        ),
      async ({ cancel, refund }) => {
        clock.now += 2 * DAY_MS;
        expect((await deliverSubscriptionCheckoutWebhook()).status).toBe(503);
        clock.now += KEPT_MS - 2 * DAY_MS + 1;
        await runDatabasePruning();
        expect(await openCheckoutBundle(metadata.bundle!)).toEqual({
          status: "missing",
        });

        expect((await deliverSubscriptionCheckoutWebhook()).status).toBe(503);
        expectActions(cancel, refund, 2, 0);
        canEnd = true;
        expect((await deliverSubscriptionCheckoutWebhook()).status).toBe(200);
        const page = await deliver();
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("refunded");
        expectActions(cancel, refund, 3, 1);
      },
    );
  });
});

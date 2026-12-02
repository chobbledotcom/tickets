/** A buyer's typed answers ride in the sealed order, not in what Stripe
 * holds, and the paid booking reads them from there for its email. */

import { assertEquals } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import {
  deliverPayment,
  rosterOf,
  useCardShop,
} from "#test/blackbox/card-shop.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { bookWithTypedNotes } from "#test-utils/checkout-text.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { configureTestEmail } from "#test-utils/email.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { installRecordingFetch } from "#test-utils/mocks.ts";

describeWithEnv("typed answers of a sealed checkout", { db: true }, () => {
  const { open } = useCardShop();
  const errors = setupErrorSpy();

  test("sends Stripe no text and puts the sealed text in one email", async () => {
    const shop = await open();
    const { sent } = await bookWithTypedNotes(shop.owner, shop.listing);
    expect(sent.location).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    const checkout = requireValue(shop.fake.checkouts.at(-1), "No checkout");
    expect(Object.keys(checkout.metadata).toSorted()).toEqual([
      "_origin",
      "bundle",
      "listing",
      "price_proof",
    ]);
    await configureTestEmail();
    const sentMail = installRecordingFetch((url) =>
      url.startsWith("https://api.resend.com/") ? new Response() : null,
    );
    try {
      expect((await deliverPayment(shop, checkout)).status).toBe(200);
      expect((await deliverPayment(shop, checkout)).status).toBe(200);
    } finally {
      sentMail.restore();
    }
    assertEquals(
      sentMail.calls.filter((call) =>
        call.url.startsWith("https://api.resend.com/"),
      ).length,
      1,
      errors.lastMessage(),
    );
    expectIncludesAll(String(sentMail.emailCall()?.body?.text), [
      "Booking note: Call my parent",
    ]);
    expect(await rosterOf(shop)).toEqual([["Sealed Buyer", 1]]);
  });
});

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { refundProviderFor } from "#test/specs/steps/refund-safety/common.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import {
  refundSafety,
  safetyBooking,
} from "#test/specs/support/refund-safety/state.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Given, Then } from "#test-utils/cucumber.ts";
import {
  chargeMoney,
  gbp,
  refundObservation,
} from "#test-utils/payment-state.ts";
import { usableInputsOfKind } from "#test-utils/test-browser/forms.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

Given(
  "Stripe says a failed refund returned {float} to {word}",
  function (this: TicketsWorld, pounds: number, who: string): void {
    const booking = safetyBooking(this, who);
    const returned = Math.round(pounds * 100);
    expect(returned).toBeGreaterThan(0);
    expect(returned).toBeLessThan(booking.amount);
    refundProviderFor(this).showCharge("stripe", booking.paymentReference, {
      ...chargeMoney(booking.amount, returned),
      refunds: [
        refundObservation({
          amount: gbp(returned),
          status: "failed",
        }),
      ],
    });
  },
);

/** The partial-return case: the only offered decision is that the returned
 * part came back — the page offers no resend and no provider check, because
 * the evidence is already final and checking again could not change it. */
Then(
  "the partial return asks for the owner's decision and never a resend",
  function (this: TicketsWorld): void {
    const browser = scenarioBrowser(this);
    assertStringIncludes(browser.pageText, "Owner decision needed");
    // The one radio is the returned-only decision; "not sent" would re-arm
    // a send that pays the returned part twice, and "check again" cannot
    // change final evidence.
    const radios = usableInputsOfKind(browser.page, "radio");
    expect(
      radios.map((input) => ({
        checked: input.hasAttribute("checked"),
        name: input.name,
        required: input.hasAttribute("required"),
        value: input.value,
      })),
    ).toEqual([
      {
        checked: false,
        name: "choice",
        required: true,
        value: "provider_confirmed_returned",
      },
    ]);
    const page = pageRoot(browser.page);
    assert(!page.querySelector('[value="provider_confirmed_not_sent"]'));
    assert(!page.querySelector('[value="check_again"]'));
  },
);

Then(
  "no provider was contacted again for {word}",
  function (this: TicketsWorld, who: string): void {
    const provider = refundProviderFor(this);
    const booking = safetyBooking(this, who);
    expect(provider.sends).toEqual([]);
    expect(provider.reads.length + provider.sends.length).toBe(
      refundSafety(this).ownerContactCount,
    );
    expect(provider.reads.at(-1)).toEqual({
      provider: "stripe",
      reference: booking.paymentReference,
    });
  },
);

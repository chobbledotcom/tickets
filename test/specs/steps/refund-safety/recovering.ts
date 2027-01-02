import { expect } from "@std/expect";
import { formatCurrency } from "#shared/currency/index.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import { makeRefundLedgerUnavailable } from "#test/specs/support/refund-safety/faults.ts";
import {
  refundSafety,
  safetyBooking,
} from "#test/specs/support/refund-safety/state.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import {
  expectOwnerWasTold,
  expectProviderSendCount,
  showCompletedStripeRefund,
} from "./common.ts";

Given(
  "Money will temporarily refuse to record {word}'s refund",
  async function (this: TicketsWorld, who: string): Promise<void> {
    showCompletedStripeRefund(this, who);
    refundSafety(this).moneyFault = await makeRefundLedgerUnavailable(
      this.cleanup,
    );
  },
);

Then(
  "the owner is warned that the provider returned {word}'s money but Money did not record it",
  function (this: TicketsWorld, _who: string): void {
    expectOwnerWasTold(
      this,
      "The payment provider sent the refund",
      "could not be recorded in Money",
    );
  },
);

Then(
  "the owner is told to fix Money and refresh the payment status",
  function (this: TicketsWorld): void {
    expectOwnerWasTold(this, "Fix Money, then refresh payment status");
  },
);

Then(
  "Stripe received one request to return {word}'s money",
  function (this: TicketsWorld, who: string): void {
    expectProviderSendCount(this, "stripe", who, 1);
  },
);

When(
  "Money can record refunds again",
  async function (this: TicketsWorld): Promise<void> {
    const fault = refundSafety(this).moneyFault;
    if (fault === undefined) {
      throw new Error("Money was never made unavailable in this story");
    }
    await fault.restore();
  },
);

Then(
  "{word}'s booking says the {float} was refunded",
  function (this: TicketsWorld, who: string, pounds: number): void {
    expect(safetyBooking(this, who).amount).toBe(Math.round(pounds * 100));
    const page = scenarioBrowser(this).pageText;
    expectIncludesAll(page, [
      formatCurrency(Math.round(pounds * 100)),
      "Refunded",
    ]);
  },
);

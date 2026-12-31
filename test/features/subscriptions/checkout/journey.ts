/** Follow one plan from the provider request to the final paid invoice. */

import { assert } from "@std/assert";
import { stub } from "@std/testing/mock";
import { buildCapacityCheckedInsert } from "#db/attendees/capacity/checks.ts";
import { execute, executeBatch } from "#db/client.ts";
import { readPart } from "#db/fill-together.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { withSubscriptionPlan } from "#features/subscriptions/booking-plan.ts";
import { cancelOwnerSubscription } from "#features/subscriptions/cancellation.ts";
import {
  type SubscribedRow,
  subscribedRowsPart,
} from "#features/subscriptions/db.ts";
import {
  checkoutPublicKey,
  checkoutReference,
  checkoutStart,
} from "#scripts/verify-models/fixtures/checkout.ts";
import {
  providerSubscription,
  seedBookingParents,
} from "#scripts/verify-models/fixtures/db.ts";
import { requireValue } from "#shared/required-value.ts";
import { stripeApi } from "#shared/stripe/index.ts";
import { subscriptionStartOf } from "#shared/stripe/subscription.ts";
import { observeCheckoutCase } from "#test/features/subscriptions/cancellation/checkout-fixture.ts";
import type {
  RenewalCase,
  RenewalPass,
} from "#test/features/subscriptions/renewals/cases.ts";
import { observePass } from "#test/features/subscriptions/renewals/observations.ts";
import { checkoutCases, observeCheckout } from "./provider.ts";

/** The stored rows of one provider subscription, and the one the join needs. */
const subscribedRowOf = async (
  subscriptionId: string,
  absent: string,
): Promise<{ row: SubscribedRow; rows: SubscribedRow[] }> => {
  const rows = (await readPart(subscribedRowsPart())).filter(
    (row) => row.subscriptionId === subscriptionId,
  );
  return { row: requireValue(rows[0], absent), rows };
};

/** This joins component contracts. It does not execute the HTTP completion route. */
export const observeJourney = async () => {
  const example = requireValue(
    checkoutCases().find(
      (item) =>
        item.policy.mode === "add_to_total" &&
        item.policy.rateBasisPoints === 2000 &&
        item.start.status === "active" &&
        item.now === "2024-01-31T10:15:00Z",
    ),
    "The joined checkout has no representative",
  );
  const attendee = 50000;
  const listing = example.start.listingId;
  await seedBookingParents(attendee, listing);
  await seedBookingParents(attendee + 1, listing + 1);
  const observed = await observeCheckout(example);
  const lines = withSubscriptionPlan(
    [
      { listingId: listing, quantity: example.quantity },
      { listingId: listing + 1, quantity: 1 },
    ],
    observed.start,
    example.policy,
  );
  await executeBatch(
    lines.map((line) => buildCapacityCheckedInsert(line, attendee)),
  );
  const capture = async (phase: string) => {
    const { row, rows } = await subscribedRowOf(
      observed.start.id,
      "The joined subscription row is absent",
    );
    return { phase, projectionCount: rows.length, row };
  };
  const stored = await capture("stored");
  await execute(
    sql`UPDATE listings SET recurring_price = 9999, recurring_interval = 'year' WHERE id = ${listing}`,
  );
  await settings.update.tax({
    mode: "calculate_from_total",
    rateBasisPoints: 5000,
  });
  const edited = await capture("edited");
  const cycle = {
    amount: example.start.amount,
    id: "a",
    paidAt: Date.parse(example.next) / 1000,
    reason: "subscription_cycle",
  };
  const firstPass: RenewalPass = {
    fault: false,
    invoices: [cycle],
    observed: "active",
    read: "found",
  };
  const lastPass: RenewalPass = {
    ...firstPass,
    invoices: [
      cycle,
      {
        ...cycle,
        amount: 303,
        id: "last",
        paidAt: Date.parse("2024-03-29T10:15:00Z") / 1000,
      },
    ],
    observed: "canceled",
  };
  const scenario: RenewalCase = {
    name: "joined",
    passes: [firstPass, lastPass],
    price: stored.row.recurringPrice,
    tax: stored.row.recurringTax,
  };
  const firstPassFacts = await observePass(scenario, stored.row, firstPass, 0);
  const renewed = await capture("renewed");
  using cancel = stub(stripeApi, "cancelSubscription", () =>
    Promise.resolve({
      resource: providerSubscription({ ...observed.start, status: "canceled" }),
      status: "found" as const,
    }),
  );
  const lastPassFacts = await observePass(
    scenario,
    renewed.row,
    lastPass,
    1,
    () => cancelOwnerSubscription(renewed.row),
  );
  const cancelled = await capture("cancelled");
  return {
    cancelTargets: cancel.calls.map(({ args }) => args[0]),
    journeys: [stored, edited, renewed, cancelled],
    observed,
    operations: [firstPassFacts, lastPassFacts],
  };
};

/** A real rejected-session retry consumes the plan and charge read from one
 * supplied Stripe subscription and first invoice. The consumed charge is the
 * one that the refund request named at the provider boundary. The callback reads its rows
 * before the isolated client closes. It never rebuilds the expected outcome. */
export const failedJourneyFacts = async () => {
  const start = checkoutStart();
  const observed = subscriptionStartOf(providerSubscription(start), {
    id: "in_failed_join",
    payments: {
      data: [
        {
          payment: {
            payment_intent: checkoutReference.reference,
            type: "payment_intent",
          },
          status: "paid",
        },
      ],
    },
  });
  const deliveries = await observeCheckoutCase(
    {
      observedReference: observed.paymentReference,
      observedStart: observed.start,
      retry: true,
      scenario: "retry",
    },
    await checkoutPublicKey(),
    async () => {
      const { row, rows } = await subscribedRowOf(
        observed.start.id,
        "The failed join lost its retained plan",
      );
      assert(rows.length === 1, "The failed join has duplicate retained plans");
      return row;
    },
  );
  return { deliveries, observed };
};

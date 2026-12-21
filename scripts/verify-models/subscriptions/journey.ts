/** These joins retain the same real rows across the model evidence boundaries. */

import { assert } from "@std/assert";
import { pick } from "@std/collections/pick";
import { stub } from "@std/testing/mock";
import { buildCapacityCheckedInsert } from "#db/attendees/capacity/checks.ts";
import { execute, executeBatch } from "#db/client.ts";
import { readPart } from "#db/fill-together.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { type SubscribedRow, subscribedRowsPart } from "#db/subscriptions.ts";
import { requireValue } from "#shared/required-value.ts";
import { subscriptionStartOf } from "#shared/stripe/subscription.ts";
import { stripeApi } from "#shared/stripe.ts";
import { withSubscriptionPlan } from "#shared/subscriptions/booking-plan.ts";
import { cancelOwnerSubscription } from "#shared/subscriptions/cancellation.ts";
import type { SubscriptionStart } from "#shared/subscriptions/plan.ts";
import { observeCheckoutCase } from "./cancellation-checkout.ts";
import {
  checkoutPublicKey,
  checkoutReference,
  checkoutStart,
} from "./cancellation-checkout-fixture.ts";
import { checkoutCases, observeCheckout } from "./checkout-provider.ts";
import { providerSubscription, seedBooking } from "./environment.ts";
import { recordPlanObservation } from "./records-facts.ts";
import type { RenewalCase, RenewalPass } from "./renewal-cases.ts";
import type { RenewalFacts } from "./renewal-facts.ts";
import {
  combinePassFacts,
  observePass,
  type PassFacts,
} from "./renewal-observations.ts";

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

/** The retry outcomes that the failed-checkout join reads from each attempt. */
const ATTEMPT_FIELDS = [
  "attempt",
  "authorityReturned",
  "confirmed",
  "held",
  "refundBeforeEnd",
  "refundCash",
  "refunds",
] as const;

/** The plan that the supplied provider reply states, under the join names. */
const observedPlanFacts = (start: SubscriptionStart) => ({
  observedAmount: start.amount,
  observedInterval: start.interval,
  observedListing: start.listingId,
  observedStatus: start.status,
  observedSubscription: start.id,
});

/** The stored booking and plan columns that both joins compare. */
const storedRowFacts = (row: SubscribedRow) => {
  const { attendeeId, id, listingId, quantity, subscriptionStatus } = row;
  return {
    ...recordPlanObservation(row),
    attendee: attendeeId,
    booking: id,
    listing: listingId,
    quantity,
    status: subscriptionStatus,
  };
};

/** This joins component contracts. It does not execute the HTTP completion route. */
export const observeJourney = async (): Promise<
  PassFacts & Pick<RenewalFacts, "expected" | "journeys" | "scenarios">
> => {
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
  await seedBooking({
    attendeeId: attendee,
    id: 50000,
    listingId: listing,
    quantity: 0,
  });
  await seedBooking({
    attendeeId: attendee + 1,
    id: 50001,
    listingId: listing + 1,
    quantity: 0,
  });
  await execute(sql`DELETE FROM listing_attendees WHERE id IN (50000, 50001)`);
  const observed = await observeCheckout(example, {});
  const { request } = observed;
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
  const capture = async (
    phase: string,
    cancelReturned = false,
  ): Promise<{
    journey: RenewalFacts["journeys"][number];
    row: SubscribedRow;
  }> => {
    const { row, rows } = await subscribedRowOf(
      observed.start.id,
      "The joined subscription row is absent",
    );
    const journey: RenewalFacts["journeys"][number] = {
      ...storedRowFacts(row),
      ...observedPlanFacts(observed.start),
      attendeeAccount: `attendee:${attendee}`,
      cancelReturned,
      checkoutAt: Date.parse(example.now) / 1000,
      expectedAttendee: attendee,
      expectedListing: listing,
      expectedTrialAt: Date.parse(example.next) / 1000,
      inputPrice: example.price,
      inputQuantity: example.quantity,
      listingAccount: `revenue:${listing}`,
      phase,
      projectionCount: rows.length,
      rate: 2000,
      requestedAmount: request.recurringAmount,
      requestedInterval: request.interval,
      requestedListing: request.metadataListing,
      requestedSubscription: request.subscriptionRead,
      trialAt: request.trialEnd,
    };
    return { journey, row };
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
  using _cancel = stub(stripeApi, "cancelSubscription", () =>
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
  const cancelled = await capture(
    "cancelled",
    lastPassFacts.value === "cancelled",
  );
  return {
    ...combinePassFacts([firstPassFacts, lastPassFacts]),
    expected: [
      { attempt: "joined:0", scenario: "joined" },
      { attempt: "joined:1", scenario: "joined" },
    ],
    journeys: [
      stored.journey,
      edited.journey,
      renewed.journey,
      cancelled.journey,
    ],
    scenarios: [
      {
        initialStatus: stored.row.subscriptionStatus,
        scenario: scenario.name,
        steps: 2,
      },
    ],
  };
};

/** A real rejected-session retry consumes the plan and charge read from one
 * supplied Stripe subscription and first invoice. The consumed charge is the
 * one that the refund request named at the provider boundary. The callback reads its rows
 * before the isolated client closes. It never rebuilds the expected outcome. */
export const failedJourneyFacts = async (): Promise<
  RenewalFacts["failedJoins"]
> => {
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
  return observeCheckoutCase(
    {
      observedReference: observed.paymentReference,
      observedStart: observed.start,
      retry: true,
      scenario: "retry",
    },
    await checkoutPublicKey(),
    "none",
    async (attempt) => {
      const { row, rows } = await subscribedRowOf(
        observed.start.id,
        "The failed join lost its retained plan",
      );
      assert(rows.length === 1, "The failed join has duplicate retained plans");
      const { price, ...stored } = storedRowFacts(row);
      return {
        ...stored,
        ...observedPlanFacts(observed.start),
        ...pick(attempt, ATTEMPT_FIELDS),
        amount: price,
        consumedReference: attempt.refundReference,
        observedReference: observed.paymentReference,
      };
    },
  );
};

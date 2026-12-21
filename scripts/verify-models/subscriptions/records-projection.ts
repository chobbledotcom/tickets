/** Subscriber projection is one row per stored booking, not per provider id.
 * The expected universe is built from seed inputs before either production read.
 * No rendered page, role, label, link, or personal-data claim is made here.
 */

import { assert } from "@std/assert";
import * as v from "valibot";
import { executeBatch } from "#db/client.ts";
import { readPart } from "#db/fill-together.ts";
import { sql } from "#db/sql.ts";
import {
  getSubscribedRowOrNull,
  type SubscribedRow,
  subscribedRowsPart,
} from "#db/subscriptions.ts";
import { mapSequential } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import {
  RecurringIntervalSchema,
  SubscriptionStatusSchema,
} from "#shared/subscriptions/plan.ts";
import { outcomeOf, seedBooking } from "./environment.ts";
import { recordPlanObservation } from "./records-facts.ts";

const projection = (
  row: SubscribedRow,
  slot: number,
  singleMatches: boolean,
) => ({
  ...recordPlanObservation(row),
  attendee: row.attendeeId,
  booking: row.id,
  listing: row.listingId,
  quantity: row.quantity,
  singleMatches,
  slot,
  status: row.subscriptionStatus,
});

const REFUSED = Symbol("refused by boundary validation");

/** Only a boundary validation error counts as the expected loud refusal. */
const rejectsInvalidPlan = async (
  read: () => Promise<unknown>,
): Promise<boolean> => {
  const outcome = await outcomeOf(read, [
    [(error) => error instanceof v.ValiError, REFUSED],
  ]);
  return outcome === REFUSED;
};

export const projectionFacts = async (beforeRead?: () => Promise<void>) => {
  const seededSpecs = SubscriptionStatusSchema.options.flatMap(
    (status, statusIndex) =>
      ([0, 1, 3] as const).map((quantity, quantityIndex) => {
        const id = statusIndex * 3 + quantityIndex + 1;
        const interval = requireValue(
          RecurringIntervalSchema.options[quantityIndex],
          "Missing recurring interval for seeded subscription",
        );
        return {
          attendeeId: (id % 2) + 1,
          id,
          listingId: (id % 2) + 11,
          plan: {
            amount: 731 + id,
            id: id <= 2 ? "sub_shared" : `sub_${id}`,
            interval,
            status,
            tax: 113,
          },
          quantity,
        };
      }),
  );
  for (const seed of seededSpecs) {
    await seedBooking(seed);
    // Different dates give each stored row a distinct slot on the same listing.
    const day = String(seed.id).padStart(2, "0");
    await executeBatch([
      sql`UPDATE listing_attendees SET start_at = ${`2026-03-${day}T00:00:00Z`} WHERE id = ${seed.id}`,
    ]);
  }
  for (const [id, attendeeId, listingId, quantity] of [
    [101, 1, 21, 0],
    [102, 2, 22, 3],
  ] as const)
    await seedBooking({ attendeeId, id, listingId, quantity });
  if (beforeRead) await beforeRead();
  const expected = seededSpecs.toReversed().map((seed, index) => ({
    attendee: seed.attendeeId,
    booking: seed.id,
    interval: seed.plan.interval,
    listing: seed.listingId,
    price: seed.plan.amount,
    quantity: seed.quantity,
    singleMatches: true,
    slot: index + 1,
    status: seed.plan.status,
    subscription: seed.plan.id,
    tax: seed.plan.tax,
  }));
  const observed = await mapSequential(
    async ([index, row]: [number, SubscribedRow]) => {
      const single = await getSubscribedRowOrNull(row.id);
      return projection(
        row,
        index + 1,
        JSON.stringify(single) === JSON.stringify(row),
      );
    },
  )([...(await readPart(subscribedRowsPart())).entries()]);
  // Ordinary and absent single reads must not invent a subscription.
  for (const id of [101, 102, 987654]) {
    assert(
      (await getSubscribedRowOrNull(id)) === null,
      `Unexpected subscribed row ${id}`,
    );
  }
  await seedBooking({
    attendeeId: 2,
    id: 999,
    listingId: 99,
    plan: {
      amount: 731,
      id: "sub_invalid",
      interval: "month",
      status: "active",
      tax: 113,
    },
    quantity: 0,
  });
  const invalidCases = [
    ["missing-interval", "", "active"],
    ["invalid-interval", "fortnight", "active"],
    ["missing-status", "month", ""],
    ["invalid-status", "month", "unknown"],
  ] as const;
  const invalid = await mapSequential(
    async ([scenario, interval, status]: (typeof invalidCases)[number]) => {
      await executeBatch([
        sql`UPDATE listing_attendees SET recurring_interval = ${interval}, subscription_status = ${status} WHERE id = 999`,
      ]);
      return {
        listThrows: await rejectsInvalidPlan(() =>
          readPart(subscribedRowsPart()),
        ),
        scenario,
        singleThrows: await rejectsInvalidPlan(() =>
          getSubscribedRowOrNull(999),
        ),
      };
    },
  )(invalidCases);
  return { expected, invalid, observed };
};

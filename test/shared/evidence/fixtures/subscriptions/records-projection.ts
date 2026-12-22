/** Read the list and each seeded id independently. A missing list row must not skip a single read. */
import { assertRejects } from "@std/assert";
import * as v from "valibot";
import { execute } from "#db/client.ts";
import { readPart } from "#db/fill-together.ts";
import { sql } from "#db/sql.ts";
import {
  getSubscribedRowOrNull,
  subscribedRowsPart,
} from "#db/subscriptions.ts";
import { mapSequential } from "#fp";
import { seedBooking } from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  RecurringIntervalSchema,
  SubscriptionStatusSchema,
} from "#shared/subscriptions/plan.ts";

const projectionSeeds = () => {
  const rows = SubscriptionStatusSchema.options.flatMap((status, index) =>
    RecurringIntervalSchema.options.map((interval, offset) => {
      const id = index * 3 + offset + 1;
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
        quantity: requireValue(
          [0, 1, 3][offset],
          "Missing projection quantity",
        ),
      };
    }),
  );
  // One more date on the same attendee and listing has the same entire plan.
  const first = requireValue(rows[0], "Missing first projection row");
  return [...rows, { ...first, id: 201 }];
};

const invalidPlan = async ([interval, status]: readonly [string, string]) => {
  await execute(
    sql`UPDATE listing_attendees SET recurring_interval = ${interval}, subscription_status = ${status} WHERE id = 999`,
  );
  const list = await assertRejects(
    () => readPart(subscribedRowsPart()),
    v.ValiError,
  );
  const single = await assertRejects(
    () => getSubscribedRowOrNull(999),
    v.ValiError,
  );
  return { list: list.message, single: single.message };
};

export const projectionFacts = async () => {
  const seeds = projectionSeeds();
  for (const [index, seed] of seeds.entries()) {
    await seedBooking(seed);
    const day = String(index + 1).padStart(2, "0");
    await execute(
      sql`UPDATE listing_attendees SET start_at = ${`2026-03-${day}T00:00:00Z`} WHERE id = ${seed.id}`,
    );
  }
  for (const [id, attendeeId, listingId, quantity] of [
    [101, 1, 21, 0],
    [102, 2, 22, 3],
  ] as const)
    await seedBooking({ attendeeId, id, listingId, quantity });
  const list = await readPart(subscribedRowsPart());
  const readSingles = mapSequential(getSubscribedRowOrNull);
  const singles = await readSingles(seeds.map(({ id }) => id));
  const ordinaryAndMissing = await readSingles([101, 102, 987654]);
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
  const invalid = await mapSequential(invalidPlan)([
    ["", "active"],
    ["fortnight", "active"],
    ["month", ""],
    ["month", "unknown"],
  ]);
  return { invalid, list, ordinaryAndMissing, seeds, singles };
};

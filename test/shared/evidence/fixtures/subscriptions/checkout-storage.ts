/** Read all six bookings before and after the listing and tax edits. */
import { buildCapacityCheckedInsert } from "#db/attendees/capacity/checks.ts";
import { executeBatch } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import {
  readStoredBookings,
  seedBooking,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { withSubscriptionPlan } from "#shared/subscriptions/booking-plan.ts";
import type { SubscriptionStart } from "#shared/subscriptions/plan.ts";
import type { CheckoutCase } from "./checkout-provider.ts";

export const observePlans = async (
  example: CheckoutCase,
  observed: SubscriptionStart,
) => {
  const { index, policy, start, quantity } = example;
  const { listingId } = start;
  const attendee = index * 10 + 3;
  const other = attendee + 1;
  const base = index * 100;
  await seedBooking({
    attendeeId: other,
    id: base,
    listingId,
    plan: {
      amount: 333,
      id: `sub_other_${index}`,
      interval: "year",
      status: "canceled",
      tax: 55,
    },
    quantity: 1,
  });
  await seedBooking({
    attendeeId: other,
    id: base + 1,
    listingId: listingId + 1,
    quantity: 0,
  });
  await executeBatch([
    sql`INSERT INTO attendees (id, created) VALUES (${attendee}, '2026-01-01T00:00:00.000Z')`,
    sql`UPDATE listings SET active = 1 WHERE id IN (${listingId}, ${listingId + 1})`,
  ]);
  // Each missing ownership check selects an earlier row instead of the last.
  const bookings = withSubscriptionPlan(
    [
      { listingId: listingId + 1, quantity: 1 },
      { listingId, packageGroupId: 81, quantity: 1 },
      { listingId, parentListingId: listingId + 1, quantity: 1 },
      { listingId, quantity },
    ],
    observed,
    policy,
  );
  await executeBatch(
    bookings.map((booking) => buildCapacityCheckedInsert(booking, attendee)),
  );
  const where = sql`attendee_id IN (${attendee}, ${other})`;
  const stored = await readStoredBookings(where);
  await executeBatch([
    update(tables.listings, {
      recurringInterval: "week",
      recurringPrice: 9999,
    }).where({ id: listingId }),
  ]);
  await settings.update.tax({
    mode: "add_to_total",
    rateBasisPoints: 5000,
  });
  return { edited: await readStoredBookings(where), example, stored };
};

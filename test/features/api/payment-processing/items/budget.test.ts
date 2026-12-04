/**
 * Revalidating a paid order must not spend one database call per line. A big
 * order would otherwise exhaust the edge request's subrequest budget and fail
 * the buyer after their money was taken.
 */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { invalidateListingsCache } from "#db/listings/records.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import {
  bookingIntent,
  buildBookingItems,
  paymentSession,
} from "#test/features/api/payment-processing/index/helpers.ts";
import { validateAllItems } from "#test/features/api/payment-processing/items/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";

/** Enough for the fixed reads, far below one read per order line. */
const ORDER_CALL_LIMIT = 8;

const orderIntent = async (
  label: string,
  lineCount: number,
): Promise<BookingIntent> =>
  bookingIntent(
    await buildBookingItems(lineCount, async (index) => {
      const listing = await createTestListing({
        maxAttendees: 20,
        name: `${label} listing ${index}`,
        unitPrice: 500,
      });
      return { e: listing.id, p: 500, q: 1 };
    }),
  );

/** Validate the order from a cold listing cache, under a hard call allowance. */
const coldValidationCalls = (intent: BookingIntent): Promise<number> => {
  invalidateListingsCache();
  return countDatabaseCalls(ORDER_CALL_LIMIT, () =>
    validateAllItems(
      paymentSession("cs_items_budget", 500 * intent.items.length, intent),
      intent,
    ),
  );
};

describeWithEnv("paid order validation budget", { db: true }, () => {
  test("costs the same reads for eight lines as for two", async () => {
    const two = await orderIntent("Small order", 2);
    const eight = await orderIntent("Large order", 8);

    expect(await coldValidationCalls(eight)).toBe(
      await coldValidationCalls(two),
    );
  });
});

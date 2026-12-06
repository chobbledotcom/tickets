import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  checkListingAvailability,
  unfitListingIds,
} from "#db/attendees/capacity/checks.ts";
import { getDb } from "#db/client.ts";
import { enableQueryLog } from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const createCappedListingWithJohn = async () => {
  const listing = await createTestListing({ maxAttendees: 2 });
  await createTestAttendee(
    listing.id,
    listing.slug,
    "John",
    "john@example.com",
  );
  return listing;
};

const expectHasAvailableSpots = async (id: number, expected: boolean) => {
  expect(await checkListingAvailability(id)).toBe(expected);
};

const setupGroupCappedSibling = async (
  groupMax: number,
  listingDurationDays: number,
  listingMaxAttendees: number,
  bookingDate: string,
  bookingQuantity: number,
) => {
  const group = await createTestGroup({ maxAttendees: groupMax });
  const listing = await createDailyTestListing({
    durationDays: listingDurationDays,
    groupId: group.id,
    maxAttendees: listingMaxAttendees,
  });
  const sibling = await createDailyTestListing({
    groupId: group.id,
    maxAttendees: 100,
  });
  await bookAttendee(sibling, { date: bookingDate, quantity: bookingQuantity });
  return { group, listing, sibling };
};

describeWithEnv(
  "db > attendees > checkListingAvailability",
  { db: true },
  () => {
    test("throws for a non-existent listing", async () => {
      await expect(checkListingAvailability(999)).rejects.toThrow(
        "Listing not found: 999",
      );
    });

    test("returns true when spots available", async () => {
      const listing = await createTestListing({ maxAttendees: 2 });
      expect(await checkListingAvailability(listing.id)).toBe(true);
    });

    test("returns true when some spots taken", async () => {
      const listing = await createCappedListingWithJohn();
      await expectHasAvailableSpots(listing.id, true);
    });

    test("returns false when listing is full", async () => {
      const listing = await createCappedListingWithJohn();
      await createTestAttendee(
        listing.id,
        listing.slug,
        "Jane",
        "jane@example.com",
      );
      await expectHasAvailableSpots(listing.id, false);
    });

    test("checks per-date capacity for daily listings", async () => {
      const listing = await createDailyTestListing({ maxAttendees: 1 });
      await bookAttendee(listing, { date: "2026-02-10" });
      expect(await checkListingAvailability(listing.id, 1, "2026-02-10")).toBe(
        false,
      );
      expect(await checkListingAvailability(listing.id, 1, "2026-02-11")).toBe(
        true,
      );
    });

    /** A range query to pin: the quantity asked for, the first day, how many
     *  days it covers, and the answer. */
    type RangeCheck = readonly [
      quantity: number,
      from: string,
      days: number,
      expected: boolean,
    ];

    /** Each row is one test: it arranges the bookings under test and pins every
     *  range query on them. A multi-day booking needs room on every day. */
    const rangeCases: readonly {
      readonly name: string;
      readonly arrange: () => Promise<{
        readonly listing: { readonly id: number };
      }>;
      readonly checks: readonly RangeCheck[];
    }[] = [
      {
        arrange: async () => {
          const listing = await createDailyTestListing({
            durationDays: 3,
            maxAttendees: 2,
          });
          await bookAttendee(listing, {
            date: "2026-05-03",
            durationDays: 1,
            quantity: 2,
          });
          return { listing };
        },
        checks: [
          [1, "2026-05-01", 3, false],
          [1, "2026-05-01", 1, true],
        ],
        name: "multi-day range: every day must have room (listing cap)",
      },
      {
        arrange: () => setupGroupCappedSibling(2, 2, 100, "2026-05-02", 2),
        checks: [[1, "2026-05-01", 2, false]],
        name: "multi-day range: every day must have room (group cap)",
      },
      {
        arrange: () => setupGroupCappedSibling(0, 3, 5, "2026-05-02", 50),
        checks: [[1, "2026-05-01", 3, true]],
        name: "multi-day range: an uncapped group never limits availability",
      },
      {
        arrange: async () => {
          // Groups normally hold one listing type, but an listing can be flipped
          // after booking — its rows must then count on every day of the range
          // (the `listing_type != 'daily'` arm of the group predicate).
          const setup = await setupGroupCappedSibling(
            5,
            2,
            100,
            "2026-09-01",
            3,
          );
          await getDb().execute(
            sql`UPDATE listings SET listing_type = 'standard' WHERE id = ${setup.sibling.id}`,
          );
          return setup;
        },
        // Sibling's 3 now count on every day — a 2-day booking far from
        // 2026-09-01 still only has 5 - 3 = 2 group spots per day.
        checks: [
          [3, "2026-11-01", 2, false],
          [2, "2026-11-01", 2, true],
        ],
        name: "multi-day range: non-daily group rows count against every day",
      },
    ];

    for (const { arrange, checks, name } of rangeCases) {
      test(name, async () => {
        const { listing } = await arrange();
        for (const [quantity, from, days, expected] of checks) {
          expect(
            await checkListingAvailability(listing.id, quantity, from, days),
          ).toBe(expected);
        }
      });
    }

    test("checks a grouped daily listing without a query per day or group", async () => {
      const group = await createTestGroup({ maxAttendees: 5 });
      const listing = await createDailyTestListing({
        groupId: group.id,
        maxAttendees: 5,
      });
      await bookAttendee(listing, { date: "2026-05-01", quantity: 1 });
      await withRequestContext(async () => {
        enableQueryLog();
        expect(
          await checkListingAvailability(listing.id, 1, "2026-05-01"),
        ).toBe(true);
        // One listing lookup plus one capacity query covers listing and group
        // limits for every day in the requested range.
        expect(getQueryLog().length).toBeLessThanOrEqual(2);
      });
    });
  },
);

describeWithEnv("db > attendees > unfitListingIds", { db: true }, () => {
  test("keeps only the lines that do not fit", async () => {
    const roomy = await createTestListing({ maxAttendees: 10 });
    const full = await createTestListing({ maxAttendees: 1 });
    await createTestAttendee(full.id, full.slug, "Full", "full@example.com");

    expect(
      await unfitListingIds([
        { date: null, durationDays: 1, listingId: roomy.id, quantity: 1 },
        { date: null, durationDays: 1, listingId: full.id, quantity: 1 },
      ]),
    ).toEqual([full.id]);
  });

  test("an all-zero-quantity edit preflights with the exclusion set", async () => {
    // The edit preflight passes the attendee whose own rows must not count.
    // A quantity-0 line carries no capacity clause, so when every line is
    // zero the statement holds no placeholder while the exclusion stays
    // bound — libsql accepts the surplus argument, and the preflight must
    // still answer fits for a no-quantity edit. If a future client tightens
    // surplus-argument handling, this test fails loudly.
    const roomy = await createTestListing({ maxAttendees: 10 });
    const attendee = await createTestAttendee(
      roomy.id,
      roomy.slug,
      "Zero",
      "zero@example.com",
    );

    expect(
      await unfitListingIds(
        [{ date: null, durationDays: 1, listingId: roomy.id, quantity: 0 }],
        attendee.id,
      ),
    ).toEqual([]);
  });
});

import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { checkListingAvailability } from "#db/attendees/capacity/checks.ts";
import {
  getGroupRemainingByGroupId,
  getGroupRemainingByListingId,
  getGroupRemainingForListing,
} from "#db/attendees/capacity/groups.ts";
import { listingAggregates } from "#db/listings/aggregates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  batchFits,
  book,
  bookedCappedGroup,
  createCappedGroupWithListings,
  groupWithListing,
} from "#test-utils/db-helpers/group-capacity.ts";
import {
  createTestGroup,
  deleteTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { expectMapValues } from "#test-utils/map-values.ts";

describeWithEnv("db > groups > capacity", { db: true, triggers: true }, () => {
  describe("capacity", () => {
    test("createAttendeeAtomic enforces group max_attendees across listings", async () => {
      const { e1, e2 } = await createCappedGroupWithListings(5, "capped");

      expect((await book(e1.id, 3)).success).toBe(true);

      const r2 = await book(e2.id, 3);
      expect(r2.success).toBe(false);
      if (!r2.success) expect(r2.reason).toBe("capacity_exceeded");

      expect((await book(e2.id, 2)).success).toBe(true);
    });

    test("createAttendeeAtomic allows booking when group has no max (0)", async () => {
      const { listing } = await groupWithListing(
        { name: "unlimited", slug: "unlimited" },
        "unlimited-listing",
        100,
      );

      expect((await book(listing.id, 50)).success).toBe(true);
    });

    test("hasAvailableSpots checks group capacity", async () => {
      const { e2 } = await bookedCappedGroup(3, "spots", 2);

      expect(await checkListingAvailability(e2.id, 1)).toBe(true);
      expect(await checkListingAvailability(e2.id, 2)).toBe(false);
    });

    test("checkBatchAvailability checks group capacity", async () => {
      const { e1, e2 } = await createCappedGroupWithListings(4, "batch");

      expect(
        await batchFits([
          [e1, 3],
          [e2, 2],
        ]),
      ).toBe(false);

      expect(
        await batchFits([
          [e1, 2],
          [e2, 2],
        ]),
      ).toBe(true);
    });

    test("checkBatchAvailability skips group check when group has no limit", async () => {
      const { listing: e1 } = await groupWithListing(
        { name: "no-limit", slug: "no-limit" },
        "no-limit-a",
        100,
      );
      const ungrouped = await createTestListing({
        maxAttendees: 100,
        name: "ungrouped",
      });

      expect(
        await batchFits([
          [e1, 50],
          [ungrouped, 50],
        ]),
      ).toBe(true);
    });

    test("checkBatchAvailability handles listings from multiple groups", async () => {
      const { e1: eA } = await createCappedGroupWithListings(3, "multi-a");
      const { e1: eB } = await createCappedGroupWithListings(3, "multi-b");

      expect(
        await batchFits([
          [eA, 2],
          [eB, 2],
        ]),
      ).toBe(true);
    });

    test("capacity check handles deleted group gracefully", async () => {
      const { group, listing } = await groupWithListing(
        { maxAttendees: 5, name: "delete-me", slug: "delete-me" },
        "orphan-listing",
      );
      await deleteTestGroup(group.id);

      expect(await checkListingAvailability(listing.id, 1)).toBe(true);
    });

    test("max_attendees is per-date for daily listings", async () => {
      const { e1: listing } = await createCappedGroupWithListings(3, "daily", {
        listingType: "daily",
      });

      expect((await book(listing.id, 3, "2026-07-01")).success).toBe(true);
      expect((await book(listing.id, 1, "2026-07-01")).success).toBe(false);
      expect((await book(listing.id, 3, "2026-07-02")).success).toBe(true);
    });

    test("daily group cap counts across multiple listings for same date", async () => {
      const { e1, e2 } = await createCappedGroupWithListings(4, "daily-multi", {
        listingType: "daily",
      });

      expect((await book(e1.id, 2, "2026-07-01")).success).toBe(true);
      expect((await book(e2.id, 2, "2026-07-01")).success).toBe(true);
      expect((await book(e2.id, 1, "2026-07-01")).success).toBe(false);
      expect((await book(e2.id, 3, "2026-07-02")).success).toBe(true);
    });

    test("hasAvailableSpots checks group capacity for daily listings with date", async () => {
      const { e1, e2 } = await createCappedGroupWithListings(3, "daily-spots", {
        listingType: "daily",
      });

      await book(e1.id, 2, "2026-08-01");

      expect(await checkListingAvailability(e2.id, 1, "2026-08-01")).toBe(true);
      expect(await checkListingAvailability(e2.id, 2, "2026-08-01")).toBe(
        false,
      );
      expect(await checkListingAvailability(e2.id, 3, "2026-08-02")).toBe(true);
    });

    test("checkBatchAvailability checks group capacity with date for daily listings", async () => {
      const { e1, e2 } = await createCappedGroupWithListings(5, "daily-batch", {
        listingType: "daily",
      });

      expect(
        await batchFits(
          [
            [e1, 3],
            [e2, 3],
          ],
          "2026-09-01",
        ),
      ).toBe(false);

      expect(
        await batchFits(
          [
            [e1, 2],
            [e2, 3],
          ],
          "2026-09-01",
        ),
      ).toBe(true);
    });

    test("checkBatchAvailability considers pre-existing attendees in group", async () => {
      const { e2 } = await bookedCappedGroup(5, "pre-exist", 3);

      expect(await batchFits([[e2, 3]])).toBe(false);

      expect(await batchFits([[e2, 2]])).toBe(true);
    });

    test("listing-level cap rejects even when group has room", async () => {
      const { listing } = await groupWithListing(
        { maxAttendees: 100, name: "big-group", slug: "big-group" },
        "small-listing",
        2,
      );

      expect((await book(listing.id, 2)).success).toBe(true);
      const r = await book(listing.id, 1);
      expect(r.success).toBe(false);
      if (!r.success) expect(r.reason).toBe("capacity_exceeded");
    });

    test("hasAvailableSpots respects listing cap even when group has room", async () => {
      const { listing } = await groupWithListing(
        { maxAttendees: 100, name: "big-group2", slug: "big-group2" },
        "tiny-listing",
        1,
      );

      await book(listing.id, 1);
      expect(await checkListingAvailability(listing.id, 1)).toBe(false);
    });

    test("checkBatchAvailability rejects when one group is full and another has room", async () => {
      const { e1: fullGroupListing } = await createCappedGroupWithListings(
        2,
        "full-grp",
      );
      const { e1: openGroupListing } = await createCappedGroupWithListings(
        10,
        "open-grp",
      );

      await book(fullGroupListing.id, 2);

      expect(
        await batchFits([
          [fullGroupListing, 1],
          [openGroupListing, 1],
        ]),
      ).toBe(false);

      expect(await batchFits([[openGroupListing, 1]])).toBe(true);
    });
  });

  describe("group remaining helpers", () => {
    /** A capped daily group, its two listings, and `e1` booked on each date. */
    const dailyGroupBookedOn = async (
      max: number,
      slug: string,
      bookings: readonly (readonly [date: string, qty: number])[],
    ) => {
      const { e1, e2, group } = await createCappedGroupWithListings(max, slug, {
        listingType: "daily",
      });
      for (const [date, qty] of bookings) await book(e1.id, qty, date);
      return { e1, e2, group };
    };

    /** A capped group booked to `quantity`, and the spots that leaves. */
    for (const [name, slug, max, quantity, remaining] of [
      [
        "getGroupRemainingByGroupId returns spots remaining for capped groups",
        "remaining",
        5,
        2,
        3,
      ],
      [
        "getGroupRemainingByGroupId reports zero when group is exactly full",
        "exact-fill",
        2,
        2,
        0,
      ],
    ] as const) {
      test(name, async () => {
        const { group } = await bookedCappedGroup(max, slug, quantity);

        const map = await getGroupRemainingByGroupId([group.id]);
        expect(map.get(group.id)).toBe(remaining);
      });
    }

    test("getGroupRemainingByGroupId uses editable booked quantities", async () => {
      const { e1, group } = await createCappedGroupWithListings(
        5,
        "manual-remaining",
      );
      await listingAggregates.update(e1.id, {
        bookedQuantity: 4,
        ticketsCount: 0,
      });

      const map = await getGroupRemainingByGroupId([group.id]);
      expect(map.get(group.id)).toBe(1);
    });

    test("getGroupRemainingByGroupId omits groups with no max set", async () => {
      const group = await createTestGroup({
        name: "unbounded",
        slug: "unbounded",
      });
      const map = await getGroupRemainingByGroupId([group.id]);
      expect(map.has(group.id)).toBe(false);
    });

    test("getGroupRemainingByGroupId returns empty map for empty input", async () => {
      const map = await getGroupRemainingByGroupId([]);
      expect(map.size).toBe(0);
    });

    test("getGroupRemainingByListingId keys remaining by listing id", async () => {
      const { e1, e2 } = await bookedCappedGroup(6, "for-listings", 4);

      const map = await getGroupRemainingByListingId([e1, e2]);
      expectMapValues(map, [
        [e1, 2],
        [e2, 2],
      ]);
    });

    /** Each listing kind the by-listing helper must skip. */
    const skippedListings = [
      {
        listing: () => createTestListing({ maxAttendees: 50, name: "loner" }),
        name: "getGroupRemainingByListingId skips ungrouped listings",
      },
      {
        listing: async () =>
          (
            await createCappedGroupWithListings(3, "daily-skip", {
              listingType: "daily",
            })
          ).e1,
        name: "getGroupRemainingByListingId skips daily listings",
      },
    ];

    for (const { listing, name } of skippedListings) {
      test(name, async () => {
        const skipped = await listing();
        const map = await getGroupRemainingByListingId([skipped]);
        expect(map.has(skipped.id)).toBe(false);
      });
    }

    test("getGroupRemainingForListing returns remaining for standard listing", async () => {
      const { e2 } = await bookedCappedGroup(4, "single-evt", 1);
      expect(await getGroupRemainingForListing(e2)).toBe(3);
    });

    /** Each listing kind the single-listing helper cannot answer for. */
    const noRemainingListings = [
      {
        listing: async () =>
          (
            await createCappedGroupWithListings(3, "single-daily", {
              listingType: "daily",
            })
          ).e1,
        name: "getGroupRemainingForListing returns undefined for daily listing",
      },
      {
        listing: () =>
          createTestListing({ maxAttendees: 50, name: "no-group" }),
        name: "getGroupRemainingForListing returns undefined when no group",
      },
    ];

    for (const { listing, name } of noRemainingListings) {
      test(name, async () => {
        expect(await getGroupRemainingForListing(await listing())).toBe(
          undefined,
        );
      });
    }

    test("getGroupRemainingByGroupId is per-date for daily-listing groups", async () => {
      const { group } = await dailyGroupBookedOn(4, "by-id-daily", [
        ["2026-09-01", 3],
        ["2026-09-02", 1],
      ]);

      const onSep1 = await getGroupRemainingByGroupId([group.id], "2026-09-01");
      const onSep2 = await getGroupRemainingByGroupId([group.id], "2026-09-02");
      expect(onSep1.get(group.id)).toBe(1);
      expect(onSep2.get(group.id)).toBe(3);
    });

    test("getGroupRemainingByListingId returns daily listings when date is given", async () => {
      const { e1, e2 } = await dailyGroupBookedOn(4, "by-evt-daily", [
        ["2026-10-01", 1],
      ]);

      const onOct1 = await getGroupRemainingByListingId([e1, e2], "2026-10-01");
      expectMapValues(onOct1, [
        [e1, 3],
        [e2, 3],
      ]);
    });

    test("getGroupRemainingForListing returns per-date remaining for daily listing", async () => {
      const { e2 } = await dailyGroupBookedOn(5, "single-daily-date", [
        ["2026-11-15", 2],
      ]);

      expect(await getGroupRemainingForListing(e2, "2026-11-15")).toBe(3);
      expect(await getGroupRemainingForListing(e2, "2026-11-16")).toBe(5);
    });
  });
});

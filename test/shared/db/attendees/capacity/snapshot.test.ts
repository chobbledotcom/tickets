/**
 * One capacity reading, many booking lengths: the snapshot must cost the same
 * whether one length or nine are asked about, and every length it works out
 * must match what reading that length on its own would say.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getListingRemainingForRange } from "#db/attendees/capacity/remaining.ts";
import {
  groupRemainingForSpan,
  loadCapacitySnapshot,
  remainingFromSnapshot,
} from "#db/attendees/capacity/snapshot.ts";
import { listingGroups } from "#db/groups/table.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { todayInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookUnits } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";
import type { ListingWithCount } from "#types";

/** A start date comfortably inside every test listing's booking window. */
const startDate = (): DateString => addDays(testDate(todayInTz("UTC")), 2);

/** Enough for the snapshot's fixed reads, far below one read per length. */
const SNAPSHOT_CALL_LIMIT = 10;

/** The listing as stored now, with its booked total up to date. */
const reload = async (listingId: number): Promise<ListingWithCount> =>
  requireValue(
    await getListingWithCount(listingId),
    `Listing ${listingId} vanished`,
  );

describeWithEnv(
  "db > attendees > capacity snapshot",
  { db: true, triggers: true },
  () => {
    /** One daily listing per booking length, each a different number of days. */
    const listingsOfLengths = async (
      label: string,
      lengths: number[],
    ): Promise<ListingWithCount[]> => {
      const listings: ListingWithCount[] = [];
      for (const days of lengths) {
        listings.push(
          await createDailyTestListing({
            durationDays: days,
            name: `${label} ${days}`,
          }),
        );
      }
      return listings;
    };

    /** Read every listing over its own length, from one snapshot. */
    const remainingPerOwnLength = async (
      listings: ListingWithCount[],
      date: string,
    ): Promise<Map<number, number>> => {
      const lengthOf = (listing: ListingWithCount): number =>
        listing.durationDays;
      const snapshot = await loadCapacitySnapshot(
        listings,
        date,
        Math.max(...listings.map(lengthOf)),
      );
      return remainingFromSnapshot(snapshot, listings, lengthOf);
    };

    it("reads nine booking lengths in the same calls as one", async () => {
      const date = startDate();
      const one = await listingsOfLengths("Single", [1]);
      const nine = await listingsOfLengths("Many", [1, 2, 3, 4, 5, 6, 7, 8, 9]);

      const calls = (listings: ListingWithCount[]): Promise<number> =>
        countDatabaseCalls(SNAPSHOT_CALL_LIMIT, () =>
          remainingPerOwnLength(listings, date),
        );

      expect(await calls(nine)).toBe(await calls(one));
    });

    it("says the same as reading each booking length on its own", async () => {
      const date = startDate();
      const listings = await listingsOfLengths("Agrees", [1, 2, 3]);
      // A booking on the third day is inside the 3-day stay and outside the
      // 1-day one, so the lengths must not all report the same figure.
      for (const listing of listings) {
        await bookUnits(listing.id, 4, addDays(testDate(date), 2));
      }

      const fromSnapshot = await remainingPerOwnLength(listings, date);
      const fullRange = await loadCapacitySnapshot(listings, date, 3);
      const overThreeDays = await getListingRemainingForRange(
        listings,
        fullRange,
      );
      expect([...overThreeDays.values()]).toEqual([6, 6, 6]);

      for (const listing of listings) {
        const onItsOwn = await getListingRemainingForRange(
          [listing],
          date,
          listing.durationDays,
        );
        expect(fromSnapshot.get(listing.id)).toBe(onItsOwn.get(listing.id));
      }
      // The one-day stay misses the booking; the three-day stay meets it.
      expect(fromSnapshot.get(listings[0]!.id)).toBe(10);
      expect(fromSnapshot.get(listings[2]!.id)).toBe(6);
    });

    it("judges a group over the widest length any of its listings takes", async () => {
      const date = startDate();
      const group = await createTestGroup({ maxAttendees: 10, name: "Shared" });
      const short = await createDailyTestListing({
        durationDays: 1,
        groupId: group.id,
        name: "Short stay",
      });
      const long = await createDailyTestListing({
        durationDays: 3,
        groupId: group.id,
        name: "Long stay",
      });
      // Booked on the third day: only the three-day stay reaches it.
      await bookUnits(short.id, 4, addDays(testDate(date), 2));

      const snapshot = await loadCapacitySnapshot([short, long], date, 3);

      // The group's cap holds on every day the listing occupies: the
      // one-day stay reads the first day's remaining, the three-day stay
      // reads the lowest day, which the late booking drained.
      expect(
        remainingFromSnapshot(snapshot, [short], () => 1).get(short.id),
      ).toBe(10);
      expect(
        remainingFromSnapshot(snapshot, [long], () => 3).get(long.id),
      ).toBe(6);
    });

    it("reads a listing with no date by its running total", async () => {
      const listing = await createTestListing({
        maxAttendees: 8,
        name: "Dateless",
      });
      await bookUnits(listing.id, 3);
      const booked = await reload(listing.id);
      const reread = (await getListingRemainingForRange([booked], null)).get(
        listing.id,
      );

      const snapshot = await loadCapacitySnapshot([booked], null, 1);
      const remaining = remainingFromSnapshot(snapshot, [booked], () => 1);

      expect(remaining.get(listing.id)).toBe(5);
      expect(remaining.get(listing.id)).toBe(reread);
    });

    it("still reads a dateless listing by its total when a date is chosen", async () => {
      const date = startDate();
      // In a capped group, so the reading has to fetch the group's date-less
      // figure for it — the daily listing alongside cannot stand in.
      const group = await createTestGroup({ maxAttendees: 4, name: "Any day" });
      const anyDay = await createTestListing({
        groupId: group.id,
        maxAttendees: 8,
        name: "Sold any day",
      });
      // A second one in no group at all: its booking has no day to sit on, so
      // only a running total can see it.
      const ungrouped = await createTestListing({
        maxAttendees: 8,
        name: "Sold any day, ungrouped",
      });
      const [oneNight] = await listingsOfLengths("Alongside", [1]);
      // Booked with no date at all: only a running total can see these.
      await bookUnits(anyDay.id, 3);
      await bookUnits(ungrouped.id, 3);
      const listings = [
        await reload(anyDay.id),
        await reload(ungrouped.id),
        oneNight!,
      ];

      const snapshot = await loadCapacitySnapshot(listings, date, 1);
      const remaining = remainingFromSnapshot(snapshot, listings, () => 1);

      // Its own 5 gives way to the group's 1 left of 4; the ungrouped one keeps
      // its 5; the daily listing is unaffected.
      expect(remaining.get(anyDay.id)).toBe(1);
      expect(remaining.get(ungrouped.id)).toBe(5);
      expect(remaining.get(oneNight!.id)).toBe(10);
    });

    it("a group's limit lowers what its listing has left", async () => {
      const date = startDate();
      const group = await createTestGroup({ maxAttendees: 4, name: "Capped" });
      const listing = await createDailyTestListing({
        durationDays: 1,
        groupId: group.id,
        maxAttendees: 10,
        name: "Roomy but capped",
      });

      const snapshot = await loadCapacitySnapshot([listing], date, 1);

      // Its own 10 gives way to the group's 4.
      expect(
        remainingFromSnapshot(snapshot, [listing], () => 1).get(listing.id),
      ).toBe(4);
    });

    it("reads one day for a stay of no days at all", async () => {
      const date = startDate();
      const [listing] = await listingsOfLengths("Zero", [1]);
      await bookUnits(listing!.id, 4, date);

      const snapshot = await loadCapacitySnapshot([listing!], date, 0);
      const remaining = remainingFromSnapshot(snapshot, [listing!], () => 0);

      // Not Infinity: a span of no days would otherwise read as no limit.
      expect(remaining.get(listing!.id)).toBe(6);
    });

    it("skips the membership lookup when the caller already knows it", async () => {
      const date = startDate();
      const listings = await listingsOfLengths("Known", [2]);
      const membership = await listingGroups.getIdsByKeys(
        listings.map((listing) => listing.id),
      );

      const withLookup = await countDatabaseCalls(SNAPSHOT_CALL_LIMIT, () =>
        loadCapacitySnapshot(listings, date, 2),
      );
      const withKnown = await countDatabaseCalls(SNAPSHOT_CALL_LIMIT, () =>
        loadCapacitySnapshot(listings, date, 2, {
          groupIdsByListingId: membership,
        }),
      );

      expect(withKnown).toBe(withLookup - 1);
    });

    it("reads each capped group's lowest remaining over one span", async () => {
      const group = await createTestGroup({
        maxAttendees: 4,
        name: "Span pool",
      });
      const listing = await createDailyTestListing({
        groupIds: [group.id],
        maxAttendees: 4,
        maxQuantity: 4,
        name: "Span member",
      });
      const date = startDate();
      await bookUnits(listing.id, 1, date);
      await bookUnits(listing.id, 2, addDays(date, 1));

      // The one-day span reads the date's own group figure; the two-day
      // span folds both days and reads the lower one.
      const oneDay = await loadCapacitySnapshot([listing], date, 1);
      expect(groupRemainingForSpan(oneDay, 1).get(group.id)).toBe(3);
      const twoDays = await loadCapacitySnapshot([listing], date, 2);
      expect(groupRemainingForSpan(twoDays, 2).get(group.id)).toBe(2);
    });
  },
);

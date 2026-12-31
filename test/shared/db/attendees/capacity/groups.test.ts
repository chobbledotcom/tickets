import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  getDatelessGroupRemaining,
  getGroupRemainingByGroupId,
  getGroupRemainingByListingId,
  groupPerDayForListingsPart,
  primeDatelessGroupTotals,
  remainingByListingOverGroups,
  sharedGroupCapacitiesRowsPart,
  stockFromCapacityRows,
} from "#db/attendees/capacity/groups.ts";
import { listingGroups } from "#db/groups/table.ts";
import { addDays } from "#shared/dates/index.ts";
import { todayInTz } from "#shared/timezone/index.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookUnits } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";

const getSharedGroupCapacities = async (
  listings: Parameters<typeof sharedGroupCapacitiesRowsPart>[0],
  options?: Parameters<typeof sharedGroupCapacitiesRowsPart>[1],
) => {
  const membership = await listingGroups.getIdsByKeys(
    listings.map((listing) => listing.id),
  );
  const rows = await readTestPart(
    sharedGroupCapacitiesRowsPart(listings, options),
  );
  return stockFromCapacityRows(rows, listings, membership, options);
};

describeWithEnv(
  "db > attendees > getDatelessGroupRemaining",
  { db: true },
  () => {
    it("includes only groups reachable from dateLessCap members", async () => {
      const standardGroup = await createTestGroup({
        maxAttendees: 5,
        name: "Standard Pool",
      });
      const dailyGroup = await createTestGroup({
        maxAttendees: 5,
        name: "Daily Pool",
      });
      const standard = await createTestListing({
        groupId: standardGroup.id,
        maxAttendees: 5,
      });
      const daily = await createDailyTestListing({
        groupId: dailyGroup.id,
        maxAttendees: 5,
      });
      const membership = await listingGroups.getIdsByKeys([
        standard.id,
        daily.id,
      ]);
      // A perDateCap member's group remaining is a per-date fact, so the
      // date-less read must include the standard member's group and exclude
      // the daily member's — not the other way round.
      const remaining = await getDatelessGroupRemaining(
        [standard, daily],
        membership,
      );
      expect(remaining.get(standardGroup.id)).toBe(5);
      expect(remaining.has(dailyGroup.id)).toBe(false);
    });

    it("returns empty maps for no listings", async () => {
      expect(await getSharedGroupCapacities([])).toEqual({
        allRemaining: new Map(),
        ownRemaining: new Map(),
        remaining: new Map(),
        staticCap: new Map(),
      });
    });

    it("reads daily totals and daily child caps when options are given", async () => {
      const capped = await createTestGroup({
        maxAttendees: 5,
        name: "Capped Pool",
      });
      const daily = await createDailyTestListing({ groupId: capped.id });
      const standard = await createTestListing({ groupId: capped.id });
      const expected = {
        allRemaining: new Map([[capped.id, 5]]),
        ownRemaining: new Map([[standard.id, 5]]),
        remaining: new Map([[capped.id, 5]]),
        staticCap: new Map([[capped.id, 5]]),
      };
      const withTotals = await getSharedGroupCapacities([standard, daily], {
        dailyChildren: [daily],
        includeDailyTotals: true,
      });
      expect(withTotals).toEqual(expected);
      const withoutChildren = await getSharedGroupCapacities(
        [standard, daily],
        { dailyChildren: [], includeDailyTotals: false },
      );
      expect(withoutChildren).toEqual(expected);
    });

    it("returns static caps only for capped groups", async () => {
      const capped = await createTestGroup({
        maxAttendees: 5,
        name: "Capped Pool",
      });
      const uncapped = await createTestGroup({ name: "Uncapped Pool" });

      const daily = await createDailyTestListing({
        groupIds: [capped.id, uncapped.id],
      });
      const standard = await createTestListing({ groupId: capped.id });
      const dailyOnly = await createTestGroup({ maxAttendees: 2 });
      const other = await createDailyTestListing({ groupId: dailyOnly.id });
      const { ownRemaining, remaining, staticCap } =
        await getSharedGroupCapacities([standard, daily, other]);
      expect(staticCap).toEqual(
        new Map([
          [capped.id, 5],
          [dailyOnly.id, 2],
        ]),
      );
      expect(remaining).toEqual(new Map([[capped.id, 5]]));
      expect(ownRemaining).toEqual(new Map([[standard.id, 5]]));
    });
  },
);

describeWithEnv(
  "db > attendees > group capacity by day",
  { db: true, triggers: true },
  () => {
    const day = (): string => addDays(testDate(todayInTz("UTC")), 2);

    it("answers for a single group capped at a single unit", async () => {
      const group = await createTestGroup({
        maxAttendees: 1,
        name: "Just one",
      });
      const listing = await createDailyTestListing({
        groupId: group.id,
        name: "Only room",
      });

      const perDay = await readTestPart(
        groupPerDayForListingsPart([listing.id], [day()]),
      );

      expect(perDay.get(group.id)?.get(day())).toBe(1);
    });

    it("omits an unlimited group even when it shares a booked member", async () => {
      const capped = await createTestGroup({
        maxAttendees: 4,
        name: "Limited",
      });
      const open = await createTestGroup({
        maxAttendees: 0,
        name: "Unlimited",
      });
      const ids = [capped.id, open.id];
      const daily = await createDailyTestListing({ groupIds: ids });
      const date = day();
      await bookUnits(daily.id, 2, date);

      const remaining = await readTestPart(
        groupPerDayForListingsPart([daily.id], [date]),
      );
      expect(remaining).toEqual(new Map([[capped.id, new Map([[date, 2]])]]));
    });

    it("takes both the any-day bookings and that day's from the limit", async () => {
      const group = await createTestGroup({ maxAttendees: 10, name: "Mixed" });
      const anyDay = await createTestListing({
        groupId: group.id,
        maxAttendees: 10,
        name: "Any day member",
      });
      const daily = await createDailyTestListing({
        groupId: group.id,
        maxAttendees: 10,
        name: "Dated member",
      });
      await bookUnits(anyDay.id, 3);
      await bookUnits(daily.id, 2, day());

      const perDay = await readTestPart(
        groupPerDayForListingsPart([anyDay.id, daily.id], [day()]),
      );

      // 10 less the 3 booked on any day less the 2 booked on this day.
      expect(perDay.get(group.id)?.get(day())).toBe(5);
    });

    it("counts both kinds of member against the limit on a chosen day", async () => {
      const group = await createTestGroup({ maxAttendees: 10, name: "Both" });
      const anyDay = await createTestListing({
        groupId: group.id,
        maxAttendees: 10,
        name: "Any day counted",
      });
      const daily = await createDailyTestListing({
        groupId: group.id,
        maxAttendees: 10,
        name: "Dated counted",
      });
      await bookUnits(anyDay.id, 3);
      await bookUnits(daily.id, 2, day());

      const remaining = await getGroupRemainingByGroupId([group.id], day());

      // 10 less the 3 booked whatever the day, less the 2 booked on this one.
      expect(remaining.get(group.id)).toBe(5);
    });

    it("reports nothing left, not one, for a full group", async () => {
      const group = await createTestGroup({ maxAttendees: 4, name: "Full" });
      const listing = await createTestListing({
        groupId: group.id,
        maxAttendees: 10,
        name: "Filler",
      });
      await bookUnits(listing.id, 4);

      const remaining = await getGroupRemainingByGroupId([group.id]);

      expect(remaining.get(group.id)).toBe(0);
    });
  },
);

describeWithEnv(
  "db > attendees > group limits per listing",
  { db: true },
  () => {
    it("gives a listing the lowest limit of the groups it is in", () => {
      const membership = new Map([
        [1, [10, 20]],
        [2, []],
      ]);
      const byGroup = new Map([
        [10, 7],
        [20, 3],
      ]);

      const perListing = remainingByListingOverGroups(
        [1, 2],
        membership,
        byGroup,
      );

      expect(perListing.get(1)).toBe(3);
      // In no capped group at all, so it has no group limit to report.
      expect(perListing.has(2)).toBe(false);
    });

    it("leaves day-by-day listings out of a read with no date", async () => {
      const standardGroup = await createTestGroup({
        maxAttendees: 6,
        name: "Any day pool",
      });
      const dailyGroup = await createTestGroup({
        maxAttendees: 6,
        name: "Dated pool",
      });
      const standard = await createTestListing({
        groupId: standardGroup.id,
        maxAttendees: 6,
        name: "Any day",
      });
      const daily = await createDailyTestListing({
        groupId: dailyGroup.id,
        maxAttendees: 6,
        name: "Dated",
      });

      const remaining = await getGroupRemainingByListingId(
        [standard, daily],
        null,
      );

      expect(remaining.get(standard.id)).toBe(6);
      expect(remaining.has(daily.id)).toBe(false);
    });
  },
);

describeWithEnv(
  "db > attendees > dateless group totals cache",
  { db: true, triggers: true },
  () => {
    it("serves primed capped and uncapped groups without querying and invalidates on write", async () => {
      const capped = await createTestGroup({
        maxAttendees: 5,
        name: "Cached cap",
      });
      const uncapped = await createTestGroup({ name: "Cached open" });
      const dailyGroup = await createTestGroup({
        maxAttendees: 4,
        name: "Daily cap",
      });
      const childCap = await createTestGroup({
        maxAttendees: 6,
        name: "Child cap",
      });
      const extraCap = await createTestGroup({
        maxAttendees: 3,
        name: "Extra cap",
      });
      const standard = await createTestListing({
        groupIds: [capped.id, uncapped.id],
        maxAttendees: 5,
      });
      const daily = await createDailyTestListing({
        groupId: dailyGroup.id,
        maxAttendees: 4,
      });
      const membership = new Map([
        [standard.id, [capped.id, uncapped.id]],
        [daily.id, [dailyGroup.id]],
      ]);

      await withRequestContext(async () => {
        primeDatelessGroupTotals(
          [
            { id: capped.id, maxAttendees: 5, total: 1 },
            { id: childCap.id, maxAttendees: 6, total: 2 },
          ],
          [standard, daily],
          membership,
        );

        const cachedCalls = await countDatabaseCalls(0, async () => {
          const remaining = await getGroupRemainingByGroupId([
            capped.id,
            uncapped.id,
            childCap.id,
          ]);
          expect(remaining).toEqual(
            new Map([
              [capped.id, 4],
              [childCap.id, 4],
            ]),
          );
          const part = sharedGroupCapacitiesRowsPart(
            [standard],
            undefined,
            membership,
          );
          expect(part.reads).toEqual([]);
          expect((await readTestPart(part)).totals).toEqual([
            { id: capped.id, maxAttendees: 5, total: 1 },
          ]);
        });
        expect(cachedCalls).toBe(0);

        const uncachedPart = sharedGroupCapacitiesRowsPart(
          [standard, daily],
          { dailyChildren: [daily], includeDailyTotals: true },
          membership,
        );
        expect(uncachedPart.reads).toHaveLength(1);
        expect(
          (await readTestPart(uncachedPart)).totals
            .map((row) => row.id)
            .toSorted((a, b) => a - b),
        ).toEqual([capped.id, dailyGroup.id].toSorted((a, b) => a - b));

        const partialCalls = await countDatabaseCalls(1, async () => {
          const remaining = await getGroupRemainingByGroupId([
            capped.id,
            extraCap.id,
          ]);
          expect(remaining).toEqual(
            new Map([
              [capped.id, 4],
              [extraCap.id, 3],
            ]),
          );
        });
        expect(partialCalls).toBe(1);

        await bookUnits(standard.id, 2);
        const refreshed = await getGroupRemainingByGroupId([capped.id]);
        expect(refreshed.get(capped.id)).toBe(3);
      });
    });
  },
);

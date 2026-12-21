import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import { attendeesApi } from "#db/attendees/api.ts";
import { getDb, queryAll } from "#db/client.ts";
import { setGroupPackageMembers } from "#db/groups.ts";
import {
  type LogisticsAssignment,
  setLogisticsAssignments,
} from "#db/logistics.ts";
import {
  agentRunSheetDatesPart,
  agentRunSheetPart,
  type DeliveryLegKind,
  getAgentRunSheetBookings,
  setLegDone,
} from "#db/logistics-run-sheet.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createListingWithAttendeeAndLogistics } from "#test-utils/db-helpers/attendee-payments.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { runAndCountRoundTrips } from "#test-utils/query-log.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

const getAgentRunSheet = (agentIds: number[], dates: string[]) =>
  readTestPart(agentRunSheetPart(agentIds, dates));

const getAgentRunSheetDates = (agentIds: number[]) =>
  readTestPart(agentRunSheetDatesPart(agentIds));

const D1 = "2026-06-16";
const D2 = "2026-06-17";
const D3 = "2026-06-18";
const D4 = "2026-06-19";

const expectStartDoneOnly = async (agentId: number): Promise<void> => {
  const legs = await getAgentRunSheet([agentId], [D1, D2]);
  expect(legs.find((l) => l.kind === "start")?.done).toBe(true);
  expect(legs.find((l) => l.kind === "end")?.done).toBe(false);
};

/** Create an attendee with one booking line, then stamp its logistics agents,
 * dates and done flags directly so the run-sheet query has known input.
 * `endDate` is stored verbatim as the exclusive `end_at`, so the collection
 * leg's run-sheet date is the day *before* it (the last booked day). */
const makeBooking = async (
  startAgentId: number | null,
  startDate: string,
  endAgentId: number | null,
  endDate: string,
  extra: {
    startTime?: string;
    endTime?: string;
    startDone?: boolean;
    endDone?: boolean;
  } = {},
): Promise<{ attendeeId: number; listingId: number }> => {
  const { attendeeId, listingId } = await createListingWithAttendeeAndLogistics(
    (id) =>
      new Map([
        [
          id,
          {
            endAgentId,
            endTime: extra.endTime ?? "",
            startAgentId,
            startTime: extra.startTime ?? "",
          },
        ],
      ]),
  );
  await getDb().execute(
    sql`UPDATE listing_attendees SET start_at = ${`${startDate}T00:00:00Z`}, end_at = ${`${endDate}T00:00:00Z`}, start_done = ${extra.startDone ? 1 : 0}, end_done = ${extra.endDone ? 1 : 0} WHERE attendee_id = ${attendeeId} AND listing_id = ${listingId}`,
  );
  return { attendeeId, listingId };
};

const insertAgent = async (name: string): Promise<number> =>
  (await records.logistics_agents.insert({ name })).id;
const insertVanAndOther = async () => ({
  other: await insertAgent("Other"),
  van: await insertAgent("Van"),
});

const vanAssignment = (van: number): LogisticsAssignment => ({
  endAgentId: van,
  endTime: "17:00",
  startAgentId: van,
  startTime: "09:00",
});

/** Stamp an attendee's logistics (agents + the D1..D2 window) on every booking
 * row of a listing, matching what the admin logistics form writes. */
const stampLogistics = async (
  attendeeId: number,
  listingId: number,
  van: number,
): Promise<void> => {
  await setLogisticsAssignments(
    attendeeId,
    false,
    new Map([[listingId, vanAssignment(van)]]),
  );
  await getDb().execute(
    sql`UPDATE listing_attendees SET start_at = ${`${D1}T00:00:00Z`}, end_at = ${`${D2}T00:00:00Z`} WHERE attendee_id = ${attendeeId} AND listing_id = ${listingId}`,
  );
};

/** A dual-path booking — the listing booked through its package AND its own
 * standalone row in one order — with the same van/dates on both rows. */
const makeDualPathBooking = async (
  van: number,
): Promise<{ attendeeId: number; listingId: number }> => {
  const group = await createTestGroup({ isPackage: true, name: "Run Kit" });
  const listing = await createTestListing({
    groupId: group.id,
    maxAttendees: 100,
    name: "Run Kit Tent",
  });
  await setGroupPackageMembers(group.id, [
    { listingId: listing.id, price: 500 },
  ]);
  const made = await attendeesApi.createAttendeeAtomic({
    bookings: [
      { listingId: listing.id, packageGroupId: group.id, quantity: 2 },
      { listingId: listing.id, quantity: 1 },
    ],
    email: "run@example.com",
    name: "Dual Path",
  });
  const attendeeId = (made as Extract<typeof made, { success: true }>)
    .attendees[0]!.id;
  await stampLogistics(attendeeId, listing.id, van);
  return { attendeeId, listingId: listing.id };
};

describeWithEnv("db logistics run-sheet", { db: true }, () => {
  let van: number;
  let other: number;
  beforeEach(async () => {
    ({ van, other } = await insertVanAndOther());
  });

  describe("getAgentRunSheet", () => {
    it("returns [] for no agent ids or no dates", async () => {
      expect(await getAgentRunSheet([], [D1])).toEqual([]);
      expect(await getAgentRunSheet([van], [])).toEqual([]);
    });

    it("yields a drop-off leg for the start agent on a matching date", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D1, null, D3, {
        startTime: "09:00",
      });
      expect(await getAgentRunSheet([van], [D1, D2])).toEqual([
        {
          agentId: van,
          attendeeId,
          date: D1,
          done: false,
          kind: "start",
          listingId,
          time: "09:00",
        },
      ]);
    });

    it("yields a collection leg for the end agent on a matching date", async () => {
      // end_at = D3 (exclusive), so the collection's run-sheet date is D2.
      const { attendeeId, listingId } = await makeBooking(other, D1, van, D3, {
        endTime: "17:00",
      });
      expect(await getAgentRunSheet([van], [D1, D2])).toEqual([
        {
          agentId: van,
          attendeeId,
          date: D2,
          done: false,
          kind: "end",
          listingId,
          time: "17:00",
        },
      ]);
    });

    it("yields both legs when one agent does drop-off and collection", async () => {
      await makeBooking(van, D1, van, D2);
      const legs = await getAgentRunSheet([van], [D1, D2]);
      expect(legs.map((l) => l.kind).sort()).toEqual(["end", "start"]);
    });

    it("yields each agent's legs when several agents share the window", async () => {
      const a = await makeBooking(van, D1, null, D2, { startTime: "09:00" });
      const b = await makeBooking(other, D1, other, D3, { startTime: "10:00" });
      const legs = await getAgentRunSheet([van, other], [D1]);
      expect(
        legs
          .map((l) => [l.agentId, l.attendeeId] as const)
          .sort((x, y) => x[0] - y[0]),
      ).toEqual([
        [other, b.attendeeId],
        [van, a.attendeeId],
      ]);
    });

    it("excludes legs whose date is outside the window", async () => {
      await makeBooking(van, D3, van, D4);
      expect(await getAgentRunSheet([van], [D1, D2])).toEqual([]);
    });

    it("issues no query at all when the agent set is empty", async () => {
      const { roundTrips, value: legs } = await runAndCountRoundTrips(() =>
        getAgentRunSheet([], [D1]),
      );
      expect(legs).toEqual([]);
      expect(roundTrips).toBe(0);
    });

    it("excludes a collection leg outside the window even when its drop-off matches", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D1, van, D4);
      expect(await getAgentRunSheet([van], [D1])).toEqual([
        {
          agentId: van,
          attendeeId,
          date: D1,
          done: false,
          kind: "start",
          listingId,
          time: "",
        },
      ]);
    });

    it("bookings whose ids run together never collapse into one leg", async () => {
      // Attendee 91 on listing 12345 and attendee 911 on listing 2345: only
      // the "|" separator in the collapse key keeps them apart.
      for (const [attendeeId, listingId] of [
        [91, 12345],
        [911, 2345],
      ]) {
        await getDb().execute(sql`INSERT INTO listing_attendees
                  (listing_id, attendee_id, quantity, start_agent_id, start_time, start_done, start_at, end_at)
                VALUES (${listingId!}, ${attendeeId!}, 1, ${van}, '', 0, ${`${D1}T00:00:00Z`}, ${`${D2}T00:00:00Z`})`);
      }
      const legs = await getAgentRunSheet([van], [D1]);
      expect(
        legs
          .filter((leg) => leg.kind === "start")
          .map((leg) => [leg.attendeeId, leg.listingId])
          .sort((a, b) => a[0]! - b[0]!),
      ).toEqual([
        [91, 12345],
        [911, 2345],
      ]);
    });

    it("excludes legs for agents not in the set", async () => {
      await makeBooking(other, D1, other, D2);
      expect(await getAgentRunSheet([van], [D1, D2])).toEqual([]);
    });

    it("ignores a collection leg when the booking has no end date", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D1, van, D1);
      await getDb().execute(
        sql`UPDATE listing_attendees SET end_at = NULL WHERE attendee_id = ${attendeeId} AND listing_id = ${listingId}`,
      );
      expect((await getAgentRunSheet([van], [D1])).map((l) => l.kind)).toEqual([
        "start",
      ]);
    });

    it("reflects the done flags", async () => {
      await makeBooking(van, D1, van, D2, { endDone: false, startDone: true });
      await expectStartDoneOnly(van);
    });

    it("a dual-path booking is ONE drop-off and ONE collection, not one per row", async () => {
      const { attendeeId, listingId } = await makeDualPathBooking(van);
      const made = await attendeesApi.createAttendeeAtomic({
        bookings: [{ listingId, quantity: 1 }],
        email: "solo@example.com",
        name: "Solo",
      });
      const soloId = (made as Extract<typeof made, { success: true }>)
        .attendees[0]!.id;
      await stampLogistics(soloId, listingId, van);

      const legs = await getAgentRunSheet([van], [D1]);
      expect(legs.map((leg) => [leg.attendeeId, leg.kind]).sort()).toEqual(
        [
          [attendeeId, "start"],
          [attendeeId, "end"],
          [soloId, "start"],
          [soloId, "end"],
        ].sort(),
      );
    });

    it("a collapsed leg is done only when EVERY path row is done", async () => {
      const { attendeeId, listingId } = await makeDualPathBooking(van);
      await getDb().execute(sql`UPDATE listing_attendees SET start_done = 1
              WHERE attendee_id = ${attendeeId} AND listing_id = ${listingId} AND package_group_id > 0`);
      const before = await getAgentRunSheet([van], [D1]);
      expect(before.find((l) => l.kind === "start")?.done).toBe(false);

      await setLegDone(attendeeId, listingId, "start", D1, true, [van]);
      const after = await getAgentRunSheet([van], [D1]);
      expect(after.find((l) => l.kind === "start")?.done).toBe(true);
      const rows = await queryAll<{ start_done: number }>(
        sql`SELECT start_done FROM listing_attendees WHERE attendee_id = ${attendeeId}`,
      );
      expect(rows.map((row) => row.start_done)).toEqual([1, 1]);
    });
  });

  describe("getAgentRunSheetBookings", () => {
    it("returns [] for empty agents, dates, or bookings", async () => {
      const one = [{ attendeeId: 1, listingId: 1 }];
      expect(await getAgentRunSheetBookings([], [D1], one)).toEqual([]);
      expect(await getAgentRunSheetBookings([van], [], one)).toEqual([]);
      expect(await getAgentRunSheetBookings([van], [D1], [])).toEqual([]);
    });

    it("returns the requested bookings whose legs two agents own on the dates", async () => {
      const a = await makeBooking(van, D1, other, D3);
      const b = await makeBooking(other, D1, van, D3);
      const rows = await getAgentRunSheetBookings([van, other], [D1], [a, b]);
      expect(
        rows
          .map((r) => [r.attendeeId, r.listingId, r.date] as const)
          .sort((x, y) => x[0] - y[0]),
      ).toEqual([
        [a.attendeeId, a.listingId, D1],
        [b.attendeeId, b.listingId, D1],
      ]);
    });

    it("leaves out a requested booking whose legs fall outside the dates", async () => {
      const inside = await makeBooking(van, D1, null, D2);
      const outside = await makeBooking(van, D3, null, D3);
      const rows = await getAgentRunSheetBookings(
        [van],
        [D1],
        [inside, outside],
      );
      expect(rows.map((r) => r.attendeeId)).toEqual([inside.attendeeId]);
    });
  });

  describe("getAgentRunSheetDates", () => {
    it("returns [] for no agent ids without hitting the database", async () => {
      const { roundTrips, value: dates } = await runAndCountRoundTrips(() =>
        getAgentRunSheetDates([]),
      );
      expect(dates).toEqual([]);
      expect(roundTrips).toBe(0);
    });

    it("returns the drop-off and collection dates, sorted and deduped", async () => {
      await makeBooking(van, D1, van, D3);
      await makeBooking(van, D2, van, D4);
      expect(await getAgentRunSheetDates([van])).toEqual([D1, D2, D3]);
    });

    it("excludes dates for agents outside the set", async () => {
      await makeBooking(other, D1, other, D2);
      expect(await getAgentRunSheetDates([van])).toEqual([]);
    });

    it("collects dates from every agent in the set", async () => {
      await makeBooking(van, D1, null, D2);
      await makeBooking(other, D2, null, D3);
      expect(await getAgentRunSheetDates([van, other])).toEqual([D1, D2]);
    });

    it("ignores no-quantity sentinel lines", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D1, van, D2);
      await getDb().execute(
        sql`UPDATE listing_attendees SET quantity = 0 WHERE attendee_id = ${attendeeId} AND listing_id = ${listingId}`,
      );
      expect(await getAgentRunSheetDates([van])).toEqual([]);
    });
  });

  describe("setLegDone", () => {
    it("returns false for no agent ids", async () => {
      expect(await setLegDone(1, 1, "start", D1, true, [])).toBe(false);
    });

    it("marks the start leg done for the owning agent", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D1, null, D2);
      expect(
        await setLegDone(attendeeId, listingId, "start", D1, true, [van]),
      ).toBe(true);
      expect((await getAgentRunSheet([van], [D1]))[0]?.done).toBe(true);
    });

    it("marks the end leg done independently of the start leg", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D1, van, D2);
      await setLegDone(attendeeId, listingId, "end", D1, true, [van]);
      const legs = await getAgentRunSheet([van], [D1]);
      expect(legs.find((l) => l.kind === "start")?.done).toBe(false);
      expect(legs.find((l) => l.kind === "end")?.done).toBe(true);
    });

    it("can unmark a leg", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D1, null, D2, {
        startDone: true,
      });
      await setLegDone(attendeeId, listingId, "start", D1, false, [van]);
      expect((await getAgentRunSheet([van], [D1]))[0]?.done).toBe(false);
    });

    it("refuses to update a leg owned by another agent", async () => {
      const { attendeeId, listingId } = await makeBooking(other, D1, null, D2);
      const kind: DeliveryLegKind = "start";
      expect(
        await setLegDone(attendeeId, listingId, kind, D1, true, [van]),
      ).toBe(false);
      expect((await getAgentRunSheet([other], [D1]))[0]?.done).toBe(false);
    });

    it("refuses to update an owning agent leg on a different date", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D3, null, D4);
      expect(
        await setLegDone(attendeeId, listingId, "start", D1, true, [van]),
      ).toBe(false);
      expect((await getAgentRunSheet([van], [D3]))[0]?.done).toBe(false);
    });

    it("marks each leg on its own date when drop-off and collection differ", async () => {
      const { attendeeId, listingId } = await makeBooking(van, D1, van, D3);
      expect(
        await setLegDone(attendeeId, listingId, "start", D1, true, [van]),
      ).toBe(true);
      expect(
        await setLegDone(attendeeId, listingId, "end", D1, true, [van]),
      ).toBe(false);
      await expectStartDoneOnly(van);
      expect(
        await setLegDone(attendeeId, listingId, "end", D2, true, [van]),
      ).toBe(true);
    });
  });
});

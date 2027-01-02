import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getDb, queryAll } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { logisticsAgents } from "#features/logistics/agents-db.ts";
import {
  bookingAssignmentKey,
  clearLogisticsAgentReferences,
  logisticsAssignmentsForAttendeesPart,
  logisticsAssignmentsPart,
  setLogisticsAssignments,
} from "#features/logistics/db.ts";
import {
  getAgentRunSheetBookings,
  runSheetBookingKey,
} from "#features/logistics/run-sheet-db.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  assignBookingLogistics,
  insertSecondBookingRow,
  logisticsAgentAssignment,
} from "#test-utils/logistics.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

const D1 = "2026-06-16";
const D2 = "2026-06-17";
const D3 = "2026-06-18";

const newAttendee = async (): Promise<{
  attendeeId: number;
  listingId: number;
}> => {
  const listing = await createTestListing({ maxAttendees: 100 });
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    "Cust",
    "c@example.com",
  );
  return { attendeeId: attendee.id, listingId: listing.id };
};

const setupDropoffAndCollection = async (split: boolean) => {
  const drop = await records.logistics_agents.insert({ name: "Drop" });
  const coll = await records.logistics_agents.insert({ name: "Coll" });
  const { attendeeId, listingId } = await newAttendee();
  const assignment = {
    endAgentId: coll.id,
    endTime: "17:00",
    startAgentId: drop.id,
    startTime: "09:00",
  };
  await setLogisticsAssignments(
    attendeeId,
    split,
    new Map([[listingId, assignment]]),
  );
  return { assignment, attendeeId, coll, drop, listingId };
};

describeWithEnv("db logistics agents", { db: true }, () => {
  it("bookingAssignmentKey joins attendee and listing ids", () => {
    expect(bookingAssignmentKey(3, 7)).toBe("3|7");
  });

  it("inserts and reads back logistics agents (decrypted)", async () => {
    await records.logistics_agents.insert({ name: "Van 1" });
    await records.logistics_agents.insert({ name: "Van 2" });
    const agents = await logisticsAgents.getAll();
    expect(agents.map((a) => a.name)).toEqual(["Van 1", "Van 2"]);
  });

  it("invalidateLogisticsAgentsCache forces a re-read", async () => {
    const agent = await records.logistics_agents.insert({
      name: "Cached Van",
    });
    await logisticsAgents.getAll();
    await records.logistics_agents.remove(agent.id);
    logisticsAgents.invalidate();
    const agents = await logisticsAgents.getAll();
    expect(agents.find((a) => a.id === agent.id)).toBe(undefined);
  });
});

describeWithEnv("db logistics assignments", { db: true }, () => {
  it("persists and reads per-listing agents + times + split flag", async () => {
    const { assignment, attendeeId, listingId } =
      await setupDropoffAndCollection(true);

    const got = await readTestPart(logisticsAssignmentsPart(attendeeId));
    expect(got.get(listingId)).toEqual(assignment);
  });

  it("persists the split flag on the attendees row", async () => {
    const { attendeeId } = await setupDropoffAndCollection(true);
    const readFlag = async (): Promise<number> =>
      (
        await queryAll<{ split_logistics_agents: number }>(
          sql`SELECT split_logistics_agents FROM attendees WHERE id = ${attendeeId}`,
        )
      )[0]!.split_logistics_agents;
    expect(await readFlag()).toBe(1);

    // Re-saving with split off (and no per-listing rows) flips the flag back.
    await setLogisticsAssignments(attendeeId, false, new Map());
    expect(await readFlag()).toBe(0);
  });

  it("logisticsAssignmentsForAttendeesPart returns [] for no ids", async () => {
    expect(
      await readTestPart(logisticsAssignmentsForAttendeesPart([])),
    ).toEqual([]);
  });

  it("logisticsAssignmentsForAttendeesPart returns one row per booking", async () => {
    const drop = await records.logistics_agents.insert({ name: "Drop" });
    const { attendeeId, listingId } = await newAttendee();
    await setLogisticsAssignments(
      attendeeId,
      false,
      new Map([
        [
          listingId,
          {
            endAgentId: null,
            endTime: "",
            startAgentId: drop.id,
            startTime: "",
          },
        ],
      ]),
    );

    const rows = await readTestPart(
      logisticsAssignmentsForAttendeesPart([attendeeId]),
    );
    expect(rows).toEqual([
      {
        attendeeId,
        endAgentId: null,
        endTime: "",
        listingId,
        startAgentId: drop.id,
        startTime: "",
      },
    ]);
  });

  it("getAgentRunSheetBookings returns empty for missing inputs", async () => {
    const booking = { attendeeId: 1, listingId: 1 };
    expect(await getAgentRunSheetBookings([], [D1], [booking])).toEqual([]);
    expect(await getAgentRunSheetBookings([1], [], [booking])).toEqual([]);
    expect(await getAgentRunSheetBookings([1], [D1], [])).toEqual([]);
  });

  it("getAgentRunSheetBookings keeps only requested bookings on the agent's run sheet", async () => {
    const van = (await records.logistics_agents.insert({ name: "Van" })).id;
    const other = (await records.logistics_agents.insert({ name: "Other" })).id;
    const mine = await newAttendee();
    const theirs = await newAttendee();

    await assignBookingLogistics(mine, logisticsAgentAssignment(van), D1, D2);
    await assignBookingLogistics(
      theirs,
      logisticsAgentAssignment(other),
      D1,
      D2,
    );

    const bookings = await getAgentRunSheetBookings(
      [van],
      [D1],
      [mine, theirs],
    );
    expect(bookings).toEqual([
      {
        attendeeId: mine.attendeeId,
        date: D1,
        listingId: mine.listingId,
        packageGroupId: 0,
        parentListingId: 0,
      },
    ]);
  });

  it("getAgentRunSheetBookings uses the run sheet collection date", async () => {
    const van = (await records.logistics_agents.insert({ name: "Van" })).id;
    const booking = await newAttendee();
    await assignBookingLogistics(
      booking,
      {
        ...logisticsAgentAssignment(van),
        startAgentId: null,
      },
      D1,
      D3,
    );

    const bookings = await getAgentRunSheetBookings([van], [D2], [booking]);
    expect(bookings).toEqual([
      {
        attendeeId: booking.attendeeId,
        // The collection leg's date is `end_at - 1 day` (D3 − 1 = D2).
        date: D1,
        listingId: booking.listingId,
        packageGroupId: 0,
        parentListingId: 0,
      },
    ]);
  });

  it("getAgentRunSheetBookings excludes no-quantity bookings", async () => {
    const van = (await records.logistics_agents.insert({ name: "Van" })).id;
    const booking = await newAttendee();
    await assignBookingLogistics(
      booking,
      logisticsAgentAssignment(van),
      D1,
      D2,
    );
    await getDb().execute(
      sql`UPDATE listing_attendees SET quantity = 0 WHERE attendee_id = ${booking.attendeeId} AND listing_id = ${booking.listingId}`,
    );

    expect(await getAgentRunSheetBookings([van], [D1], [booking])).toEqual([]);
  });

  it("getAgentRunSheetBookings keeps only the matched row when one attendee has two rows on the same listing on different dates", async () => {
    // Two rows for one attendee on the same listing must differ on `start_at`
    // (the row's unique slot is `listing_id, attendee_id, start_at,
    // parent_listing_id, package_group_id`). An agent who owns only one row's
    // leg must NOT see the other row's date/quantity: returning the (attendee,
    // listing) pair alone would let one assigned row bless a sibling outside
    // the agent's run sheet.
    const van = (await records.logistics_agents.insert({ name: "Van" })).id;
    const { attendeeId, listingId } = await newAttendee();
    // Row A (D1, drop-off owned by `van`):
    await assignBookingLogistics(
      { attendeeId, listingId },
      logisticsAgentAssignment(van),
      D1,
      D2,
    );
    // Row B (D3, no agent — never on `van`'s run sheet):
    await insertSecondBookingRow(attendeeId, listingId, D3);

    const bookings = await getAgentRunSheetBookings(
      [van],
      [D1],
      [{ attendeeId, listingId }],
    );
    // Only Row A's slot identity comes back; Row B (D3, no agent) is filtered.
    expect(bookings).toEqual([
      {
        attendeeId,
        date: D1,
        listingId,
        packageGroupId: 0,
        parentListingId: 0,
      },
    ]);

    // The filter side: an entry on Row B's slot identity must NOT match the
    // keys built from Row A's identity. Same (attendee, listing), different
    // `date`, must produce different keys.
    const rowAKey = runSheetBookingKey({
      attendeeId,
      date: D1,
      listingId,
      packageGroupId: 0,
      parentListingId: 0,
    });
    const rowBKey = runSheetBookingKey({
      attendeeId,
      date: D3,
      listingId,
      packageGroupId: 0,
      parentListingId: 0,
    });
    expect(rowAKey).not.toBe(rowBKey);
    expect(new Set(bookings.map(runSheetBookingKey)).has(rowAKey)).toBe(true);
    expect(new Set(bookings.map(runSheetBookingKey)).has(rowBKey)).toBe(false);
  });

  it("clearLogisticsAgentReferences nulls agents but keeps times", async () => {
    const { assignment, attendeeId, drop, listingId } =
      await setupDropoffAndCollection(false);

    await clearLogisticsAgentReferences(drop.id);

    const got = await readTestPart(logisticsAssignmentsPart(attendeeId));
    // Drop reference cleared, the (different) end agent and times are untouched.
    expect(got.get(listingId)).toEqual({ ...assignment, startAgentId: null });
  });

  it("clearLogisticsAgentReferences nulls end references for that agent only", async () => {
    const first = await setupDropoffAndCollection(false);
    const second = await setupDropoffAndCollection(false); // its own agent pair

    await clearLogisticsAgentReferences(first.coll.id);

    // The end reference is cleared; the start agent and times survive.
    const got = await readTestPart(logisticsAssignmentsPart(first.attendeeId));
    expect(got.get(first.listingId)).toEqual({
      ...first.assignment,
      endAgentId: null,
    });
    // Another booking's references to DIFFERENT agents are untouched.
    const other = await readTestPart(
      logisticsAssignmentsPart(second.attendeeId),
    );
    expect(other.get(second.listingId)).toEqual(second.assignment);
  });
});

/**
 * Servicing edge cases — date boundaries.
 *
 * Year rollover, leap day, and the "today" boundary for the upcoming-events
 * filter — each a place where ISO 8601 lexicographic ordering or a `>= DATE('now')`
 * predicate can silently shift a day.
 */
import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getListingRemainingForRange } from "#db/attendees/capacity/remaining.ts";
import { getDb } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDailyTestListing,
  createTestListing,
  deleteTestListing,
} from "#test-utils/db-helpers/listings.ts";
import {
  createServicingHold,
  createTestServicingEvent,
  getServicingEvent,
  renderAdminPage,
} from "#test-utils/servicing.ts";

describeWithEnv("servicing edge cases — date boundaries", { db: true }, () => {
  it("a servicing hold spanning a year boundary consumes capacity for both years correctly", async () => {
    // ISO 8601 lexicographic ordering must hold across the year rollover:
    // '2026-12-31T00:00:00Z' < '2027-01-01T00:00:00Z' < '2027-01-02T00:00:00Z'.
    const listing = await createDailyTestListing({
      maxAttendees: 5,
      name: "L",
    });
    await createServicingHold({
      date: "2026-12-30",
      durationDays: 3,
      listing: { maxAttendees: 5, name: "L" },
      quantity: 2,
    });
    // [2026-12-30, 2027-01-02) covers 12-30, 12-31, 01-01.
    expect(await getListingRemainingForRange(listing.id, "2026-12-30")).toBe(3);
    expect(await getListingRemainingForRange(listing.id, "2026-12-31")).toBe(3);
    expect(await getListingRemainingForRange(listing.id, "2027-01-01")).toBe(3);
    // The day after the span (01-02) is excluded — the half-open boundary.
    expect(await getListingRemainingForRange(listing.id, "2027-01-02")).toBe(5);
  });

  it("a servicing hold on Feb 29 (leap day) and the day after rolls over correctly", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 5,
      name: "L",
    });
    await createServicingHold({
      date: "2028-02-29",
      durationDays: 2,
      listing: { maxAttendees: 5, name: "L" },
      quantity: 3,
    });
    // [2028-02-29, 2028-03-02) covers 02-29 and 03-01 (2028 is a leap year).
    expect(await getListingRemainingForRange(listing.id, "2028-02-29")).toBe(2);
    expect(await getListingRemainingForRange(listing.id, "2028-03-01")).toBe(2);
    // 03-02 is excluded.
    expect(await getListingRemainingForRange(listing.id, "2028-03-02")).toBe(5);
  });

  it("the admin home 'upcoming service events' includes a hold dated today (boundary inclusion)", async () => {
    // The upcoming-events filter likely uses start_at >= today. A hold dated
    // today must appear (today is "upcoming", not "past").
    const listing = await createDailyTestListing({
      maxAttendees: 5,
      name: "L",
    });
    const today = new Date().toISOString().slice(0, 10);
    const { id } = await createTestServicingEvent({
      bookings: [{ date: today, listingId: listing.id, quantity: 2 }],
      name: "Today Service",
    });
    const body = await renderAdminPage("/admin/");
    expectIncludesAll(body, ["Today Service", `/admin/servicing/${id}`]);
  });

  it("a past-dated hold is excluded from the upcoming-events list (boundary exclusion)", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 5,
      name: "L",
    });
    await createTestServicingEvent({
      bookings: [{ date: "2000-01-01", listingId: listing.id, quantity: 2 }],
      name: "Ancient Service",
    });
    const body = await renderAdminPage("/admin/");
    assert(!body.includes("Ancient Service"));
  });

  it("keeps a past job off the dashboard after its last dated listing goes", async () => {
    const room = await createDailyTestListing({ name: "Room" });
    const hall = await createTestListing({ name: "Hall" });
    const day = "2020-02-29";
    const daily = { date: day, listingId: room.id, quantity: 1 };
    const standard = { listingId: hall.id, quantity: 1 };
    const past = await createTestServicingEvent({
      bookings: [daily],
      name: "Past work",
    });
    const mixed = await createTestServicingEvent({
      bookings: [standard, daily],
      name: "Past mixed work",
    });
    const db = getDb();
    expect(
      (
        await db.execute(
          sql`SELECT service_date FROM attendees WHERE id = ${mixed.id}`,
        )
      ).rows[0]?.service_date,
    ).toBe(day);
    // A backup from before job dates has only the hold date.
    await db.execute(
      sql`UPDATE attendees SET service_date = NULL WHERE id = ${past.id}`,
    );
    await deleteTestListing(room);
    expect(await getServicingEvent(past.id)).toMatchObject({
      bookings: [],
      date: day,
    });
    expect(await getServicingEvent(mixed.id)).toMatchObject({
      bookings: [{ ...standard, date: null }],
      date: day,
    });
    const dashboard = await renderAdminPage("/admin/");
    expect(dashboard).not.toContain("Past work");
    expect(dashboard).not.toContain("Past mixed work");
  });

  it("uses the remaining daily hold before the saved date on a standard hold", async () => {
    const first = await createDailyTestListing({ name: "First room" });
    const last = await createDailyTestListing({ name: "Last room" });
    const hall = await createTestListing({ name: "Hall" });
    const date = "2099-06-12";
    const { id } = await createTestServicingEvent({
      bookings: [
        { listingId: hall.id, quantity: 1 },
        { date: "2020-01-01", listingId: first.id, quantity: 1 },
        { date, listingId: last.id, quantity: 1 },
      ],
      name: "Floor repairs",
    });
    await deleteTestListing(first);
    expect(
      (
        await getDb().execute(
          sql`SELECT service_date FROM attendees WHERE id = ${id}`,
        )
      ).rows[0]?.service_date,
    ).toBe(date);
    expect((await getServicingEvent(id))?.date).toBe(date);
    const list = await renderAdminPage("/admin/servicing");
    expect(list).toContain("2099");
    expect(list).not.toContain("2020");
    await deleteTestListing(last);
    expect((await getServicingEvent(id))?.date).toBe(date);
    expect(await renderAdminPage("/admin/")).toContain("Floor repairs");
  });

  it("orders whole events by their earliest dated hold and keeps all their quantities", async () => {
    const daily = await createDailyTestListing({
      maxAttendees: 20,
      name: "Day",
    });
    const later = await createDailyTestListing({
      maxAttendees: 20,
      name: "Later",
    });
    const fixed = await createTestListing({ maxAttendees: 20, name: "Room" });
    const mixed = (name: string, date: string) =>
      createTestServicingEvent({
        bookings: [
          { listingId: fixed.id, quantity: 3 },
          { date: "2099-05-03", listingId: later.id, quantity: 1 },
          { date, listingId: daily.id, quantity: 2 },
        ],
        name,
      });
    await mixed("Past mixed", "2000-01-01");
    await mixed("Future mixed", "2099-05-02");
    await createTestServicingEvent({
      bookings: [],
      date: "2099-05-01",
      name: "Unlinked first",
    });
    await mixed("Same day mixed", "2099-05-01");
    await mixed("Today mixed", new Date().toISOString().slice(0, 10));

    const dashboard = await renderAdminPage("/admin/");
    const events = dashboard.match(
      /(?:Past|Today|Same day|Future) mixed|Unlinked first/g,
    );
    expect(events).toEqual([
      "Past mixed",
      "Today mixed",
      "Unlinked first",
      "Same day mixed",
      "Future mixed",
    ]);
    expect(dashboard.match(/3 listings · 6/g)).toEqual([
      "3 listings · 6",
      "3 listings · 6",
      "3 listings · 6",
      "3 listings · 6",
    ]);
  });

  it("an undated servicing event always appears in upcoming regardless of created date", async () => {
    // Old filter: COALESCE(DATE(ea.start_at), SUBSTR(a.created, 1, 10)) >= ?
    // Ages out undated events whose `created` timestamp falls before today.
    // Fix: (ea.start_at IS NULL OR DATE(ea.start_at) >= ?) — no date = always upcoming.
    const listing = await createTestListing({ maxAttendees: 10, name: "L" });
    const { id } = await createTestServicingEvent({
      bookings: [{ listingId: listing.id, quantity: 1 }],
      name: "Undated Service",
    });
    // Backdate the created timestamp far into the past.
    await getDb().execute(
      sql`UPDATE attendees SET created = ${"2000-01-01T00:00:00.000Z"} WHERE id = ${id}`,
    );
    const body = await renderAdminPage("/admin/");
    assertStringIncludes(body, "Undated Service");
  });
});

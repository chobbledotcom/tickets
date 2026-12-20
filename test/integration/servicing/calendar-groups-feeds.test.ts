/**
 * Servicing §8 — calendar, groups & feeds.
 *
 * Operator decision: servicing holds DO appear on the admin calendar (so the
 * operator can see what's blocking a day), linked to `/admin/servicing/:id`
 * and visually marked so they don't read as a customer. They do NOT leak into
 * the CalDAV/ICS syndication feed (external clients) nor the groups page's
 * attendee list.
 *
 * Implementation contract (test-first):
 *   - The admin calendar loader includes `kind='servicing'` rows (it is the one
 *     admin surface that intentionally shows them) and tags each with a
 *     `servicing` flag the template renders as a distinct marker + the
 *     kind-aware admin link from §0.
 *   - The group roster and CalDAV feed exclude servicing holds.
 */
import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeLinksPart } from "#db/attendees/queries.ts";
import { getAttendeesByListingIds } from "#db/listings/attendees.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import {
  createServicingHold,
  expectServicingLink,
  renderAdminPage,
} from "#test-utils/servicing.ts";
import { getTestSession } from "#test-utils/session.ts";

const CALENDAR_DATE = "2026-07-01";

/** Create a daily listing + a servicing hold on the calendar date. */
const createCalendarHold = async (
  listingOverrides: Parameters<typeof createDailyTestListing>[0] = {},
) => {
  const listing = await createDailyTestListing({
    maxAttendees: 5,
    name: "Room A",
    ...listingOverrides,
  });
  const { id } = await createServicingHold({
    date: CALENDAR_DATE,
    listing: { name: "Room A", ...listingOverrides },
    name: "Boiler Service",
    quantity: 2,
  });
  return { id, listing };
};

describeWithEnv("servicing §8 — calendar, groups & feeds", { db: true }, () => {
  it("servicing events appear on the admin calendar for their date", async () => {
    await createCalendarHold();
    const body = await renderAdminPage(`/admin/calendar?date=${CALENDAR_DATE}`);
    assertStringIncludes(body, "Boiler Service");
  });

  it("calendar links a servicing event to /admin/servicing/:id, not /admin/attendees/:id", async () => {
    const { id } = await createCalendarHold();
    const body = await renderAdminPage(`/admin/calendar?date=${CALENDAR_DATE}`);
    expectServicingLink(body, id);
  });

  it("servicing events are visually distinct on the calendar (marked, not customer-styled)", async () => {
    await createCalendarHold();
    const body = await renderAdminPage(`/admin/calendar?date=${CALENDAR_DATE}`);
    expect(body).toMatch(
      /data-servicing|class="[^"]*servicing|servicing-event/i,
    );
  });

  it("the group roster and listing lookup exclude servicing", async () => {
    const group = await createTestGroup({
      maxAttendees: 10,
      name: "G",
      slug: "g",
    });
    const a = await createTestListing({
      groupId: group.id,
      maxAttendees: 10,
      name: "GA",
    });
    await createServicingHold({
      listing: { groupId: group.id, name: "GA" },
      name: "Group Service",
    });
    const rows = await getAttendeesByListingIds([a.id], true);
    // The only booking on the listing is the servicing hold, and servicing is
    // excluded from this reader — so no rows come back. Asserting the empty set
    // directly; a `rows.every(kind !== SERVICING)` would be vacuously true on
    // the empty array and prove nothing.
    expect(rows).toEqual([]);
    const roster = await renderAdminPage(`/admin/groups/${group.id}/attendees`);
    expect(roster).toContain("No customers yet");
    expect(roster).not.toContain("Group Service");
  });

  it("kind lookups return an empty map for an empty attendee id list", async () => {
    const links = await readTestPart(
      attendeeLinksPart([], () => {
        throw new Error("An empty log must not ask for a key");
      }),
    );
    expect(links).toEqual({ kinds: new Map(), names: new Map() });
  });

  it("listing attendee lookup returns no rows for an empty listing id list", async () => {
    expect(await getAttendeesByListingIds([])).toEqual([]);
  });

  it("listing attendee lookup defaults object filters to attendee-only rows", async () => {
    const { listing } = await createServicingHold({
      date: CALENDAR_DATE,
      listing: { maxAttendees: 5, name: "Object Filter Room" },
      name: "Object Filter Service",
      quantity: 2,
    });
    expect(await getAttendeesByListingIds([listing.id], {})).toEqual([]);
  });

  it("calendar scope includes servicing rows when explicitly requested", async () => {
    const { id, listing } = await createServicingHold({
      date: CALENDAR_DATE,
      listing: { maxAttendees: 5, name: "Calendar Scope Room" },
      name: "Calendar Scope Service",
      quantity: 2,
    });
    const rows = await getAttendeesByListingIds([listing.id], {
      activeOnly: true,
      kindScope: "attendees-and-servicing",
    });
    expect(rows.map((row) => row.id)).toEqual([id]);
    expect(rows[0]!.quantity).toBe(2);
  });

  it("CalDAV feed excludes servicing events (no servicing VEVENT leaks)", async () => {
    await createCalendarHold();
    const { settings } = await import("#db/settings.ts");
    settings.setForTest({ calendar_feeds_enabled: true });
    try {
      const { cookie } = await getTestSession();
      const body = await (
        await awaitTestRequest("/caldav/events.ics", { cookie })
      ).text();
      assertStringIncludes(body, "BEGIN:VCALENDAR");
      assert(!body.includes("Boiler Service"));
      assert(!body.includes("SUMMARY:Boiler Service"));
    } finally {
      settings.clearTestOverride("calendar_feeds_enabled");
    }
  });
});

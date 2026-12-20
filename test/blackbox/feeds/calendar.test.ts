/**
 * Operational CalDAV attendee feed (`/caldav/events.ics`): feature gating,
 * cookie and API-key authentication, attendee vs listing grouping, dateless
 * and zero-quantity exclusions, blank-name fallback, and agent assignment
 * scoping.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addBooking,
  addedThrough,
  addListing,
  openApiKey,
  openShop,
} from "#test/blackbox/seed.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { createTestAgentSession } from "#test-utils/session.ts";

/** Request `/caldav/events.ics` authenticated with an API key Bearer token. */
const fetchWithApiKey = async (apiKey: string) => {
  const response = await inProcess(
    new Request("http://localhost/caldav/events.ics", {
      headers: { authorization: `Bearer ${apiKey}`, host: "localhost" },
    }),
  );
  return {
    body: await response.text(),
    contentType: response.headers.get("content-type"),
    status: response.status,
  };
};

describeWithEnv("blackbox > calendar attendee feed", { db: true }, () => {
  it("gates disabled and unauthenticated requests, serves cookie sessions and API keys in both groupings, and excludes dateless or zero-quantity rows", async () => {
    const anon = createApp(inProcess);
    const disabled = await anon.get("/caldav/events.ics");
    expect(disabled.status).toBe(404);
    expect(disabled.html).toBe("Not found");

    const { api, app } = await openShop();
    await app.submit(
      "/admin/settings/advanced",
      {
        calendarFeedsEnabled: "true",
        calendarFeedsGroupBy: "attendees",
      },
      "/admin/settings/calendar-feeds",
    );

    expect((await anon.get("/caldav/events.ics")).status).toBe(401);

    const dated = await addListing(api, {
      date: "2026-08-01T09:30:00Z",
      location: "Main Hall",
      max_attendees: 10,
      name: "Summer Show",
    });
    const dateless = await addListing(api, {
      max_attendees: 10,
      name: "Open Voucher",
    });

    const realId = await addBooking(api, dated, { name: "Alice Example" });
    await addBooking(api, dateless, { name: "No Date Buyer" });
    const { attendee: blankNamed } = await createTestAttendeeDirect(
      dated.id,
      "",
      "blank@example.com",
    );
    const { attendee: ghost } = await createTestAttendeeDirect(
      dated.id,
      "Ghost Buyer",
      "ghost@example.com",
    );
    await rawDbClient().execute({
      args: [ghost.id, dated.id],
      sql: "UPDATE listing_attendees SET quantity = 0 WHERE attendee_id = ? AND listing_id = ?",
    });

    // Safe GET with a browser cookie session needs no CSRF header.
    const cookieFeed = await app.get("/caldav/events.ics");
    expect(cookieFeed.status).toBe(200);
    expect(cookieFeed.headers.get("content-type")).toBe(
      "text/calendar; charset=utf-8",
    );
    expect(
      cookieFeed.html.startsWith(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
          "PRODID:-//Chobble Tickets//EN\r\n" +
          "X-WR-CALNAME:Listings\r\nBEGIN:VEVENT\r\n",
      ),
    ).toBe(true);
    expect(cookieFeed.html.endsWith("\r\nEND:VEVENT\r\nEND:VCALENDAR")).toBe(
      true,
    );

    const apiKey = await openApiKey(app, "Calendar Key");

    // Attendee grouping: summary is attendee name (or Customer <id>), description is listing name.
    const byAttendee = await fetchWithApiKey(apiKey);
    expect(byAttendee.status).toBe(200);
    expect(byAttendee.contentType).toBe("text/calendar; charset=utf-8");
    expectIncludesAll(byAttendee.body, [
      `UID:attendee-${realId}-listing-${dated.id}@localhost`,
      "SUMMARY:Alice Example",
      "DESCRIPTION:Summer Show — open the site for details",
      `URL:https://localhost/admin/attendees/${realId}`,
      "DTSTART:20260801T093000Z",
      "LOCATION:Main Hall",
      `SUMMARY:Customer ${blankNamed.id}`,
    ]);
    expect(byAttendee.body).not.toContain("No Date Buyer");
    expect(byAttendee.body).not.toContain("Ghost Buyer");

    // Listing grouping: swaps summary and description.
    await app.submit(
      "/admin/settings/advanced",
      {
        calendarFeedsEnabled: "true",
        calendarFeedsGroupBy: "listings",
      },
      "/admin/settings/calendar-feeds",
    );
    const byListing = await fetchWithApiKey(apiKey);
    expect(byListing.status).toBe(200);
    expectIncludesAll(byListing.body, [
      "SUMMARY:Summer Show",
      "DESCRIPTION:Alice Example — open the site for details",
    ]);
  });

  it("limits agent sessions to attendees assigned to their logistics agents", async () => {
    const { api, app } = await openShop();
    await app.submit(
      "/admin/settings/advanced",
      {
        calendarFeedsEnabled: "true",
        calendarFeedsGroupBy: "attendees",
      },
      "/admin/settings/calendar-feeds",
    );

    const vanId = await addedThrough(app, "/admin/logistics", () =>
      app.submit("/admin/logistics", { name: "Van 1" }),
    );
    const show = await addListing(api, {
      date: "2026-10-03T11:00:00Z",
      max_attendees: 10,
      name: "Delivery Show",
      uses_logistics: true,
    });
    const assignedId = await addBooking(api, show, { name: "Visible Person" });
    await addBooking(api, show, { name: "Hidden Person" });

    const saved = await app.submit(`/admin/attendees/${assignedId}/logistics`, {
      logisticsStart: String(vanId),
    });
    expect(saved.status).toBe(303);

    const agentApp = createApp(
      inProcess,
      (await createTestAgentSession({ agentIds: [vanId] })).cookie,
    );
    const agentFeed = await agentApp.get("/caldav/events.ics");
    expect(agentFeed.status).toBe(200);
    expect(agentFeed.html).toContain("SUMMARY:Visible Person");
    expect(agentFeed.html).not.toContain("Hidden Person");
  });
});

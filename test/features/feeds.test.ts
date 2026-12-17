import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { escapeIcs } from "#routes/feeds/syndication.ts";
import { escapeXml } from "#shared/xml.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createHiddenPackageGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { createTestNewsPost } from "#test-utils/db-helpers/misc.ts";
import { mockRequest } from "#test-utils/request.ts";
import { createTestApiKeyFull, requestAsApiKey } from "#test-utils/session.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describe("escapeIcs", () => {
  it("escapes each character iCalendar reserves", () => {
    expect(escapeIcs("a;b")).toBe("a\\;b");
    expect(escapeIcs("a,b")).toBe("a\\,b");
    expect(escapeIcs("a\nb")).toBe("a\\nb");
  });

  it("escapes the backslash first, so an escape is not escaped twice", () => {
    expect(escapeIcs("\\")).toBe("\\\\");
    expect(escapeIcs("\\;")).toBe("\\\\\\;");
  });

  it("escapes every occurrence, not only the first", () => {
    expect(escapeIcs("a;b;c")).toBe("a\\;b\\;c");
  });

  it("leaves text with nothing to escape as it was", () => {
    expect(escapeIcs("Summer party 2026")).toBe("Summer party 2026");
  });
});

describe("escapeXml", () => {
  it("escapes what HTML escaping covers", () => {
    expect(escapeXml("<a>&")).toBe("&lt;a&gt;&amp;");
  });

  it("escapes the apostrophe HTML escaping leaves alone", () => {
    expect(escapeXml("it's")).toBe("it&apos;s");
  });

  it("escapes the double quote too", () => {
    expect(escapeXml('say "hi"')).toBe("say &quot;hi&quot;");
  });
});

const feedBody = async (path: string): Promise<string> =>
  (await handleRequest(mockRequest(path))).text();

describeWithEnv("listing feed contracts", { db: true }, () => {
  it("keeps package entries separate and writes valid iCalendar lines", async () => {
    await enablePublicSite();
    const bundle = await createHiddenPackageGroup("Weekend bundle");
    await createTestListing({
      bookableAlone: true,
      groupId: bundle.id,
      location: "Member hall",
      name: "Named member",
    });
    const parent = await createTestListing({ name: "Parent listing" });
    const child = await createTestListing({ name: "Child listing" });
    await listingChildren.setIds(parent.id, [child.id]);

    const body = await feedBody("/feeds/listings.ics");
    expect(
      body.startsWith(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
          "PRODID:-//Chobble Tickets//EN\r\n",
      ),
    ).toBe(true);
    expect(body.endsWith("\r\nEND:VCALENDAR")).toBe(true);
    assert(!body.includes(`UID:listing-${child.id}@`));

    const packageEntry = body
      .split("BEGIN:VEVENT\r\n")
      .find((entry) => entry.includes(`UID:package-${bundle.id}@`));
    const listed = packageEntry!.split("\r\nEND:VEVENT")[0]!;
    assertStringIncludes(listed, "SUMMARY:Weekend bundle");
    assert(!listed.includes("LOCATION:"));
    assertStringIncludes(packageEntry!, "\r\nEND:VEVENT");
  });

  it("uses newlines between RSS documents, items, and details", async () => {
    await enablePublicSite();
    await createTestListing({
      date: "2026-06-15T14:00",
      description: "A great listing",
      location: "Town Hall",
      name: "Full listing",
    });

    const body = await feedBody("/feeds/listings.rss");
    expect(
      body.startsWith(
        '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<rss version="2.0">\n  <channel>\n',
      ),
    ).toBe(true);
    expectIncludesAll(body, [
      "    <item>\n      <title>Full listing</title>\n",
      "<description>A great listing\n" +
        "Date: Mon, 15 Jun 2026 14:00:00 GMT\n" +
        "Location: Town Hall</description>",
    ]);
    expect(body.endsWith("\n  </channel>\n</rss>")).toBe(true);
  });
});

describeWithEnv("news feed contracts", { db: true }, () => {
  it("uses News when the site has no title", async () => {
    await enablePublicSite();
    await createTestNewsPost("Feed title post");

    const body = await feedBody("/feeds/news.rss");
    expectIncludesAll(body, [
      "<title>News</title>",
      "<description>News from News</description>",
    ]);
  });
});

describeWithEnv("calendar feed contracts", { db: true }, () => {
  it("returns the complete not-found response when feeds are disabled", async () => {
    const response = await handleRequest(mockRequest("/caldav/events.ics"));
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
  });

  it("writes framed events and excludes no-quantity bookings", async () => {
    await settings.update.calendarFeedsEnabled(true);
    await settings.update.calendarFeedsGroupBy("attendees");
    const { apiKey } = await createTestApiKeyFull("Calendar contract");
    const listing = await createTestListing({
      date: "2026-08-01T09:30",
      maxAttendees: 10,
      name: "Summer show",
    });
    await createTestAttendeeDirect(
      listing.id,
      "Real person",
      "real@example.com",
    );
    const { attendee: ghost } = await createTestAttendeeDirect(
      listing.id,
      "No quantity person",
      "ghost@example.com",
    );
    await getDb().execute(
      sql`UPDATE listing_attendees SET quantity = 0 WHERE attendee_id = ${ghost.id} AND listing_id = ${listing.id}`,
    );

    const response = await handleRequest(
      requestAsApiKey("/caldav/events.ics", apiKey),
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(
      body.startsWith(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
          "PRODID:-//Chobble Tickets//EN\r\n" +
          "X-WR-CALNAME:Listings\r\nBEGIN:VEVENT\r\n",
      ),
    ).toBe(true);
    assertStringIncludes(body, "SUMMARY:Real person");
    assertStringIncludes(
      body,
      "DESCRIPTION:Summer show — open the site for details",
    );
    assert(!body.includes("No quantity person"));
    expect(body.endsWith("\r\nEND:VEVENT\r\nEND:VCALENDAR")).toBe(true);
  });
});

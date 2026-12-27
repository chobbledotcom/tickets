/**
 * Public listing syndication feeds (`/feeds/listings.ics` and
 * `/feeds/listings.rss`): site gating, response headers, empty wrappers,
 * RFC 5545 VEVENT output, escaping, standalone exclusions, and basic public
 * group syndication.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  createGroup,
  fetchFeed,
  veventBlocks,
} from "#test/blackbox/feeds/support.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

describeWithEnv("blackbox > public listing feeds", { db: true }, () => {
  it("redirects to admin login while public site is off, then serves empty wrappers, site title, escaping, and exclusions", async () => {
    const anon = createApp(inProcess);
    for (const path of ["/feeds/listings.ics", "/feeds/listings.rss"]) {
      const gated = await anon.get(path);
      expect(gated.status).toBe(302);
      expect(gated.location).toBe("/admin/login");
    }

    const { api, app } = await openShop();

    // Empty site returns valid wrappers with default title "Listings".
    const emptyIcs = await fetchFeed("/feeds/listings.ics");
    expect(emptyIcs).toBe(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Chobble Tickets//EN",
        "X-WR-CALNAME:Listings",
        "END:VCALENDAR",
      ].join("\r\n"),
    );
    const emptyRss = await fetchFeed("/feeds/listings.rss");
    expect(emptyRss).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
        "  <channel>",
        "    <title>Listings</title>",
        "    <link>https://localhost/listings</link>",
        "    <description>Listings from Listings</description>",
        '    <atom:link href="https://localhost/feeds/listings.rss" rel="self" type="application/rss+xml" />',
        "  </channel>",
        "</rss>",
      ].join("\n"),
    );

    await app.submit("/admin/site", { websiteTitle: "My & Co, Shows" });

    // Standalone listing with special characters in every field.
    const special = await addListing(api, {
      date: "2026-06-15T14:00:00Z",
      description: 'Fun, games; "hello" & goodbye',
      location: "Hall A, Floor 2",
      max_attendees: 100,
      name: "Rock & Roll <Live>; Night",
    });

    // Exclusions: inactive, closed, hidden, purchase_only, and non-standalone child.
    const inactive = await addListing(api, {
      max_attendees: 50,
      name: "Inactive Show",
    });
    expect(
      (await api.post(`/api/admin/listings/${inactive.id}/deactivate`, {}))
        .status,
    ).toBe(200);
    await addListing(api, {
      closes_at: "2020-01-01T00:00:00Z",
      max_attendees: 50,
      name: "Closed Show",
    });
    await addListing(api, {
      hidden: true,
      max_attendees: 50,
      name: "Secret Show",
    });
    await addListing(api, {
      max_attendees: 50,
      name: "Merch Only",
      purchase_only: true,
    });
    const child = await addListing(api, {
      max_attendees: 50,
      name: "Child Only",
    });
    const parent = await addListing(api, {
      child_listing_ids: [child.id],
      max_attendees: 50,
      name: "Parent Show",
    });

    const ics = await fetchFeed("/feeds/listings.ics");
    expect(veventBlocks(ics)).toHaveLength(2);
    expectIncludesAll(ics, [
      "X-WR-CALNAME:My & Co\\, Shows",
      `UID:listing-${special.id}@localhost`,
      "DTSTAMP:",
      "SUMMARY:Rock & Roll <Live>\\; Night",
      `URL:https://localhost/ticket/${special.slug}`,
      'DESCRIPTION:Fun\\, games\\; "hello" & goodbye',
      "DTSTART:20260615T140000Z",
      "LOCATION:Hall A\\, Floor 2",
      `UID:listing-${parent.id}@localhost`,
    ]);

    const rss = await fetchFeed("/feeds/listings.rss");
    expect(rss.match(/<item>/g)).toHaveLength(2);
    expect(rss.match(/<pubDate>/g)).toHaveLength(2);
    expectIncludesAll(rss, [
      "<title>My &amp; Co, Shows</title>",
      "<description>Listings from My &amp; Co, Shows</description>",
      '    <atom:link href="https://localhost/feeds/listings.rss" rel="self" type="application/rss+xml" />',
      "<title>Rock &amp; Roll &lt;Live&gt;; Night</title>",
      `<guid isPermaLink="true">https://localhost/ticket/${special.slug}</guid>`,
      "Fun, games; &quot;hello&quot; &amp; goodbye\nDate: Monday 15 June 2026 at 14:00 UTC\nLocation: Hall A, Floor 2",
      "<pubDate>",
    ]);

    for (const absent of [
      "Inactive Show",
      "Closed Show",
      "Secret Show",
      "Merch Only",
      "Child Only",
      `UID:listing-${child.id}@`,
    ]) {
      expect(ics).not.toContain(absent);
      expect(rss).not.toContain(absent);
    }
  });

  it("reads capped group feeds in three database calls", async () => {
    const { api } = await openShop();
    const group = await createGroup(api, {
      max_attendees: 8,
      name: "Capped group",
    });
    await addListing(api, {
      group_ids: [group.id],
      max_attendees: 8,
      name: "Tier",
    });
    const app = createApp(inProcess);
    for (const path of ["/feeds/listings.ics", "/feeds/listings.rss"]) {
      const read = () => app.get(path);
      const { calls, result } = await measureWarmRequest(read, read);
      expect(result.status).toBe(200);
      expect(calls).toBeLessThanOrEqual(3);
    }
  });

  it("emits RFC 5545 VEVENTs and syndicates a public group once instead of its member tiers", async () => {
    const { api } = await openShop();
    const folk = await createGroup(api, {
      description: "Monthly folk night",
      name: "Underground Folk Collective",
    });
    const normal = await addListing(api, {
      date: "2026-09-18T19:30:00Z",
      description: "Normal tier",
      group_ids: [folk.id],
      location: "Crumpsall Hall",
      max_attendees: 50,
      name: "Normal",
    });
    const solidarity = await addListing(api, {
      date: "2026-09-18T19:30:00Z",
      group_ids: [folk.id],
      location: "Crumpsall Hall",
      max_attendees: 50,
      name: "Solidarity",
    });
    const concession = await addListing(api, {
      date: "2026-09-18T19:30:00Z",
      group_ids: [folk.id],
      location: "Crumpsall Hall",
      max_attendees: 50,
      name: "Concession",
    });
    const raffle = await addListing(api, {
      date: "2026-09-18T20:45:00Z",
      description: "Win prizes",
      group_ids: [folk.id],
      location: "Bar Area",
      max_attendees: 50,
      name: "Raffle Tickets",
    });
    const solo = await addListing(api, {
      date: "2026-09-20T18:00:00Z",
      location: "Chapel",
      max_attendees: 30,
      name: "Solo Acoustic",
    });

    const ics = await fetchFeed("/feeds/listings.ics");
    expect(ics).not.toContain("VLISTING");
    expect(veventBlocks(ics)).toHaveLength(2);
    expectIncludesAll(ics, [
      "BEGIN:VEVENT\r\n",
      "\r\nEND:VEVENT",
      `UID:group-${folk.id}@localhost`,
      "SUMMARY:Underground Folk Collective",
      `URL:https://localhost/ticket/${folk.slug}`,
      "DESCRIPTION:Monthly folk night",
      "DTSTART:20260918T193000Z",
      "LOCATION:Crumpsall Hall",
      `UID:listing-${solo.id}@localhost`,
      "SUMMARY:Solo Acoustic",
    ]);
    for (const member of [normal, solidarity, concession, raffle]) {
      expect(ics).not.toContain(`/ticket/${member.slug}`);
      expect(ics).not.toContain(`UID:listing-${member.id}@`);
    }
    expect(ics).not.toContain("Raffle Tickets");
    expect(ics).not.toContain("Bar Area");

    const rss = await fetchFeed("/feeds/listings.rss");
    expect(rss.match(/<item>/g)).toHaveLength(2);
    expect(rss.match(/<pubDate>/g)).toHaveLength(2);
    expectIncludesAll(rss, [
      "<title>Underground Folk Collective</title>",
      `<link>https://localhost/ticket/${folk.slug}</link>`,
      "Monthly folk night",
      "Date: Friday 18 September 2026 at 19:30 UTC",
      "Location: Crumpsall Hall",
      "<title>Solo Acoustic</title>",
      `<link>https://localhost/ticket/${solo.slug}</link>`,
    ]);
    // Folk Night (Sep 18) sorts chronologically before Solo Acoustic (Sep 20).
    expect(rss.indexOf("Underground Folk Collective")).toBeLessThan(
      rss.indexOf("Solo Acoustic"),
    );
    expect(ics.indexOf("Underground Folk Collective")).toBeLessThan(
      ics.indexOf("Solo Acoustic"),
    );
    for (const member of [normal, solidarity, concession, raffle]) {
      expect(rss).not.toContain(`/ticket/${member.slug}`);
    }
    expect(rss).not.toContain("Raffle Tickets");
  });
});

/**
 * Public listing syndication feeds (`/feeds/listings.ics` and
 * `/feeds/listings.rss`): RFC 5545 VEVENT output, public group syndication in
 * place of member listings, derived group metadata, visibility boundaries, and
 * package concealment.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import type { Api } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addBooking, addListing, openShop } from "#test/blackbox/seed.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAgentSession } from "#test-utils/session.ts";

const GroupResponse = v.object({
  group: v.looseObject({ id: v.number(), slug: v.string() }),
});

/** Create a group through the admin JSON API and return its id and slug. */
const createGroup = async (
  api: Api,
  fields: { name: string } & Record<string, unknown>,
): Promise<{ id: number; slug: string }> => {
  const answer = await api.post("/api/admin/groups", {
    max_attendees: 0,
    ...fields,
  });
  expect(answer.status).toBe(201);
  return v.parse(GroupResponse, answer.body).group;
};

/** Fetch a public feed as an anonymous visitor and assert HTTP 200. */
const fetchFeed = async (path: string): Promise<string> => {
  const page = await createApp(inProcess).get(path);
  expect(page.status).toBe(200);
  return page.html;
};

/** Split an ICS document into its VEVENT blocks (excluding the calendar header). */
const veventBlocks = (ics: string): string[] =>
  ics
    .split("BEGIN:VEVENT\r\n")
    .slice(1)
    .map((block) => block.split("\r\nEND:VEVENT")[0] as string);

describeWithEnv("blackbox > listing feeds", { db: true }, () => {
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
    const blocks = veventBlocks(ics);
    expect(blocks).toHaveLength(2);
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
    expectIncludesAll(rss, [
      "<title>Underground Folk Collective</title>",
      `<link>https://localhost/ticket/${folk.slug}</link>`,
      "Monthly folk night",
      "Date: Fri, 18 Sep 2026 19:30:00 GMT",
      "Location: Crumpsall Hall",
      "<title>Solo Acoustic</title>",
      `<link>https://localhost/ticket/${solo.slug}</link>`,
    ]);
    for (const member of [normal, solidarity, concession, raffle]) {
      expect(rss).not.toContain(`/ticket/${member.slug}`);
    }
    expect(rss).not.toContain("Raffle Tickets");
  });

  it("derives fallback description, earliest open date, and date-ordered location while ignoring hidden and closed overrides", async () => {
    const { api } = await openShop();
    // Group with no own description: prefers non-hidden open members ordered by date.
    const concert = await createGroup(api, {
      name: "Autumn Concert",
    });
    await addListing(api, {
      date: "2026-10-10T20:45:00Z",
      description: "Late encore description",
      group_ids: [concert.id],
      location: "Late Room",
      max_attendees: 50,
      name: "Late Encore",
    });
    await addListing(api, {
      date: "2026-10-10T19:30:00Z",
      description: "",
      group_ids: [concert.id],
      location: "",
      max_attendees: 50,
      name: "A Doors Bare",
    });
    await addListing(api, {
      date: "2026-10-10T19:30:00Z",
      description: "Main doors description",
      group_ids: [concert.id],
      location: "Main Hall",
      max_attendees: 50,
      name: "B Doors Detailed",
    });
    await addListing(api, {
      date: "2026-10-10T18:00:00Z",
      description: "Hidden soundcheck",
      group_ids: [concert.id],
      hidden: true,
      location: "Backstage",
      max_attendees: 10,
      name: "Soundcheck VIP",
    });
    await addListing(api, {
      closes_at: "2020-01-01T00:00:00Z",
      date: "2026-10-10T17:00:00Z",
      description: "Closed early bird",
      group_ids: [concert.id],
      location: "Closed Box",
      max_attendees: 10,
      name: "Closed Early Bird",
    });
    await addListing(api, {
      date: "2026-10-10T16:00:00Z",
      description: "Merch voucher",
      group_ids: [concert.id],
      location: "Merch Stall",
      max_attendees: 10,
      name: "T-Shirt Voucher",
      purchase_only: true,
    });

    // Public group whose only open member is hidden (under show_hidden_listings: true)
    // still falls back to that member's undated metadata.
    const hiddenMembersGroup = await createGroup(api, {
      name: "Members Only Tiers",
      show_hidden_listings: true,
    });
    await addListing(api, {
      description: "Hidden tier details",
      group_ids: [hiddenMembersGroup.id],
      hidden: true,
      location: "Vault",
      max_attendees: 20,
      name: "Secret Tier",
    });

    // Public group with only a daily listing omits DTSTART (daily date stays hidden).
    const dailyGroup = await createGroup(api, {
      name: "Daily Pass Group",
    });
    await addListing(api, {
      date: "2026-11-11T11:00:00Z",
      group_ids: [dailyGroup.id],
      listing_type: "daily",
      location: "Park Gate",
      max_attendees: 20,
      name: "Day Entry",
    });

    const ics = await fetchFeed("/feeds/listings.ics");
    const blocks = veventBlocks(ics);
    expect(blocks).toHaveLength(3);

    const concertBlock = blocks.find((b) =>
      b.includes(`UID:group-${concert.id}@localhost`),
    );
    expectIncludesAll(concertBlock as string, [
      "SUMMARY:Autumn Concert",
      "DESCRIPTION:Main doors description",
      "DTSTART:20261010T193000Z",
      "LOCATION:Main Hall",
    ]);
    expect(concertBlock).not.toContain("Backstage");
    expect(concertBlock).not.toContain("Closed Box");
    expect(concertBlock).not.toContain("Merch Stall");
    expect(concertBlock).not.toContain("Late Room");

    const hiddenMembersBlock = blocks.find((b) =>
      b.includes(`UID:group-${hiddenMembersGroup.id}@localhost`),
    );
    expectIncludesAll(hiddenMembersBlock as string, [
      "SUMMARY:Members Only Tiers",
      "DESCRIPTION:Hidden tier details",
      "LOCATION:Vault",
    ]);
    expect(hiddenMembersBlock).not.toContain("DTSTART:");

    const dailyBlock = blocks.find((b) =>
      b.includes(`UID:group-${dailyGroup.id}@localhost`),
    );
    expectIncludesAll(dailyBlock as string, [
      "SUMMARY:Daily Pass Group",
      "LOCATION:Park Gate",
    ]);
    expect(dailyBlock).not.toContain("DTSTART:");
    expect(dailyBlock).not.toContain("20261111");

    const rss = await fetchFeed("/feeds/listings.rss");
    expectIncludesAll(rss, [
      "<title>Autumn Concert</title>",
      "Main doors description\nDate: Sat, 10 Oct 2026 19:30:00 GMT\nLocation: Main Hall",
      "<title>Members Only Tiers</title>",
      "Hidden tier details\nLocation: Vault",
      "<title>Daily Pass Group</title>",
      "Location: Park Gate",
    ]);
    expect(rss).not.toContain("Backstage");
    expect(rss).not.toContain("Closed Box");
    expect(rss).not.toContain("Merch Stall");
  });

  it("handles hidden groups, closed or purchase-only groups, multi-group listings, and package visibility", async () => {
    const { api } = await openShop();

    // Closed-only regular group is omitted.
    const closedGroup = await createGroup(api, { name: "Past Gig" });
    await addListing(api, {
      closes_at: "2020-01-01T00:00:00Z",
      date: "2026-08-01T19:00:00Z",
      group_ids: [closedGroup.id],
      max_attendees: 10,
      name: "Past Ticket",
    });

    // Purchase-only regular group is omitted.
    const merchGroup = await createGroup(api, { name: "Merch Table" });
    await addListing(api, {
      group_ids: [merchGroup.id],
      max_attendees: 10,
      name: "Tote Bag",
      purchase_only: true,
    });

    // Hidden group is omitted; its non-hidden member stays syndicated individually.
    const hiddenGroup = await createGroup(api, {
      hidden: true,
      name: "Internal Grouping",
    });
    const hiddenGroupListing = await addListing(api, {
      group_ids: [hiddenGroup.id],
      max_attendees: 20,
      name: "Standalone In Hidden Group",
    });

    // Listing in BOTH a hidden group and a syndicated public group is covered by the public group.
    const publicGroup = await createGroup(api, { name: "Public Showcase" });
    const sharedMember = await addListing(api, {
      group_ids: [hiddenGroup.id, publicGroup.id],
      max_attendees: 20,
      name: "Shared Tier",
    });

    // Open package syndicates as package-<id> with derived metadata and suppresses its member.
    const openPkg = await createGroup(api, {
      is_package: true,
      name: "Weekend Package",
    });
    const openPkgMember = await addListing(api, {
      date: "2026-12-05T19:00:00Z",
      description: "Friday night pass",
      group_ids: [openPkg.id],
      location: "Festival Tent",
      max_attendees: 20,
      name: "Friday Pass",
    });

    // Concealed package (hide_package_listings: true) keeps its own metadata and suppresses its member.
    const concealedPkg = await createGroup(api, {
      description: "Mystery bundle",
      hide_package_listings: true,
      is_package: true,
      name: "Mystery Package",
    });
    const concealedMember = await addListing(api, {
      date: "2026-12-06T20:00:00Z",
      description: "Concealed member text",
      group_ids: [concealedPkg.id],
      location: "Secret Barn",
      max_attendees: 20,
      name: "Concealed Item",
    });

    // Unbookable package (one inactive member) is omitted, so its active member stays standalone.
    const brokenPkg = await createGroup(api, {
      is_package: true,
      name: "Broken Bundle",
    });
    const survivingMember = await addListing(api, {
      group_ids: [brokenPkg.id],
      max_attendees: 20,
      name: "Surviving Member",
    });
    const inactiveMember = await addListing(api, {
      group_ids: [brokenPkg.id],
      max_attendees: 20,
      name: "Inactive Member",
    });
    expect(
      (
        await api.post(
          `/api/admin/listings/${inactiveMember.id}/deactivate`,
          {},
        )
      ).status,
    ).toBe(200);

    const ics = await fetchFeed("/feeds/listings.ics");
    const blocks = veventBlocks(ics);
    expect(blocks).toHaveLength(5);

    expectIncludesAll(ics, [
      `UID:listing-${hiddenGroupListing.id}@localhost`,
      "SUMMARY:Standalone In Hidden Group",
      `UID:group-${publicGroup.id}@localhost`,
      "SUMMARY:Public Showcase",
      `UID:package-${openPkg.id}@localhost`,
      "SUMMARY:Weekend Package",
      "DTSTART:20261205T190000Z",
      "LOCATION:Festival Tent",
      "DESCRIPTION:Friday night pass",
      `UID:package-${concealedPkg.id}@localhost`,
      "SUMMARY:Mystery Package",
      "DESCRIPTION:Mystery bundle",
      `UID:listing-${survivingMember.id}@localhost`,
      "SUMMARY:Surviving Member",
    ]);

    const concealedBlock = blocks.find((b) =>
      b.includes(`UID:package-${concealedPkg.id}@localhost`),
    );
    expect(concealedBlock).not.toContain("DTSTART:");
    expect(concealedBlock).not.toContain("LOCATION:");
    expect(concealedBlock).not.toContain("Secret Barn");
    expect(concealedBlock).not.toContain("Concealed member text");

    for (const absent of [
      "Past Gig",
      "Past Ticket",
      "Merch Table",
      "Tote Bag",
      "Internal Grouping",
      "Shared Tier",
      `/ticket/${sharedMember.slug}`,
      "Friday Pass",
      `/ticket/${openPkgMember.slug}`,
      "Concealed Item",
      `/ticket/${concealedMember.slug}`,
      "Broken Bundle",
      "Inactive Member",
    ]) {
      expect(ics).not.toContain(absent);
    }

    const rss = await fetchFeed("/feeds/listings.rss");
    expect(rss.match(/<item>/g)).toHaveLength(5);
    expectIncludesAll(rss, [
      "<title>Standalone In Hidden Group</title>",
      "<title>Public Showcase</title>",
      "<title>Weekend Package</title>",
      "Friday night pass\nDate: Sat, 05 Dec 2026 19:00:00 GMT\nLocation: Festival Tent",
      "<title>Mystery Package</title>",
      "<description>Mystery bundle</description>",
      "<title>Surviving Member</title>",
    ]);
    expect(rss).not.toContain("Secret Barn");
    expect(rss).not.toContain("Shared Tier");
    expect(rss).not.toContain("Friday Pass");
    expect(rss).not.toContain("Concealed Item");
  });

  it("drops a regular group whose only open member is a hidden child, and scopes caldav feeds for agents", async () => {
    const { api, app } = await openShop();

    // Closed normal member + open hidden child: the hidden child is absent from
    // standalone `listings`, so regular-group classification must still see it
    // and drop the group.
    const hiddenChildGroup = await createGroup(api, {
      name: "Closed With Hidden Add-on",
      show_hidden_listings: true,
    });
    await addListing(api, {
      closes_at: "2020-01-01T00:00:00Z",
      group_ids: [hiddenChildGroup.id],
      max_attendees: 10,
      name: "Closed Main",
    });
    const hiddenChild = await addListing(api, {
      group_ids: [hiddenChildGroup.id],
      hidden: true,
      max_attendees: 10,
      name: "Hidden Add-on",
    });
    const externalParent = await addListing(api, {
      child_listing_ids: [hiddenChild.id],
      date: "2026-10-20T19:00:00Z",
      max_attendees: 10,
      name: "External Parent",
    });

    const ics = await fetchFeed("/feeds/listings.ics");
    expect(ics).not.toContain("Closed With Hidden Add-on");
    expect(ics).toContain(`UID:listing-${externalParent.id}@localhost`);

    // Operational CalDAV feed: owner sees attendee summary + listing
    // description; an unassigned agent sees no bookings.
    await app.submit(
      "/admin/settings/advanced",
      {
        calendarFeedsEnabled: "true",
        calendarFeedsGroupBy: "attendees",
      },
      "/admin/settings/calendar-feeds",
    );
    await addBooking(api, externalParent, { name: "Ada Lovelace" });

    const ownerCal = await app.get("/caldav/events.ics");
    expect(ownerCal.status).toBe(200);
    expectIncludesAll(ownerCal.html, [
      "SUMMARY:Ada Lovelace",
      "DESCRIPTION:External Parent — open the site for details",
    ]);

    const agentApp = createApp(
      inProcess,
      (await createTestAgentSession()).cookie,
    );
    const agentCal = await agentApp.get("/caldav/events.ics");
    expect(agentCal.status).toBe(200);
    expect(agentCal.html).not.toContain("Ada Lovelace");
  });
});
